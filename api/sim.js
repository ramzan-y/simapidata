import * as cheerio from "cheerio";

function normalizeQuery(rawValue) {
  return String(rawValue || "").replace(/[\s\-]+/g, "").trim();
}

export default async function handler(req, res) {
  // CORS Headers (taake kisi bhi frontend se CORS error na aaye)
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  // Preflight OPTIONS request handle karna
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "GET") {
    return res.status(405).json({ status: false, message: "Only GET method is allowed" });
  }

  const rawQuery = req.query.num || req.query.query || req.query.cnic;
  const debug = ["1", "true", "yes"].includes(String(req.query.debug || "").toLowerCase());

  const queryVal = normalizeQuery(rawQuery);
  if (!queryVal) {
    return res.status(400).json({
      status: false,
      message: "Please provide ?num= parameter (mobile number or 13-digit CNIC)"
    });
  }

  const url = "https://selfownerdetails.com/numberData.php";

  const headers = {
    "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
    "accept-language": "en-US",
    "cache-control": "max-age=0",
    "content-type": "application/x-www-form-urlencoded",
    "origin": "https://selfownerdetails.com",
    "referer": "https://selfownerdetails.com/",
    "sec-ch-ua": '"Chromium";v="127", "Not)A;Brand";v="99", "Microsoft Edge Simulate";v="127", "Lemur";v="127"',
    "sec-ch-ua-mobile": "?1",
    "sec-ch-ua-platform": '"Android"',
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
    "sec-fetch-site": "same-origin",
    "sec-fetch-user": "?1",
    "upgrade-insecure-requests": "1",
    "user-agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Mobile Safari/537.36"
  };

  const formBody = new URLSearchParams({
    numberCnic: queryVal,
    authorized: "yes",
    search: ""
  });

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    const response = await fetch(url, {
      method: "POST",
      headers,
      body: formBody.toString(),
      signal: controller.signal
    });

    clearTimeout(timeoutId);
    const html = await response.text();

    if (!response.ok) {
      const errOut = {
        status: false,
        message: `Upstream server error: ${response.status}`
      };
      if (debug) errOut.debug_html_snippet = html.slice(0, 1500);
      return res.status(502).json(errOut);
    }

    // Cheerio se HTML parse karna
    const $ = cheerio.load(html);
    const table = $("table").first();

    if (!table.length) {
      const notFoundOut = {
        status: false,
        message: "No record found or blocked/challenge by source"
      };
      if (debug) {
        notFoundOut.debug_text_preview = $("body").text().replace(/\s+/g, " ").trim().slice(0, 1000);
        notFoundOut.debug_html_snippet = html.slice(0, 2000);
      }
      return res.status(404).json(notFoundOut);
    }

    const records = [];
    const rows = table.find("tr");

    // Index 1 se loop chalayenge (0 header row hoti hai)
    rows.slice(1).each((_, row) => {
      const cols = $(row)
        .find("td")
        .map((__, td) => $(td).text().replace(/\s+/g, " ").trim())
        .get();

      if (cols.length >= 4) {
        records.push({
          mobile: cols[0],
          name: cols[1],
          cnic: cols[2],
          address: cols[3]
        });
      }
    });

    if (records.length === 0) {
      const emptyOut = {
        status: false,
        message: "Table found, but no matching data rows"
      };
      if (debug) emptyOut.debug_html_snippet = $.html(table).slice(0, 2000);
      return res.status(404).json(emptyOut);
    }

    const result = {
      status: true,
      query: queryVal,
      count: records.length,
      data: records,
      developer: "Ramzan Ahsan"
    };

    if (debug) {
      result.debug_rows_count = rows.length;
    }

    return res.status(200).json(result);
  } catch (error) {
    const isTimeout = error.name === "AbortError";
    return res.status(502).json({
      status: false,
      message: isTimeout ? "Request timed out while contacting source" : error.message
    });
  }
}
