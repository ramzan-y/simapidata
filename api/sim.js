import * as cheerio from "cheerio";

const TARGET_URL = "https://selfownerdetails.com/numberData.php";

const HEADERS = {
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

function normalizeQuery(rawValue) {
  return String(rawValue || "").replace(/[\s\-]+/g, "").trim();
}

function isCnic(value) {
  return /^\d{13}$/.test(value);
}

// Mobile number ko compare karne ke liye last 10 digits nikalna (e.g. 03001234567 -> 3001234567)
function normalizeMobileKey(mobile) {
  const digits = String(mobile || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

async function querySource(term) {
  const formBody = new URLSearchParams({
    numberCnic: term,
    authorized: "yes",
    search: ""
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(TARGET_URL, {
      method: "POST",
      headers: HEADERS,
      body: formBody.toString(),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      return { ok: false, error: `Upstream server error: ${response.status}`, records: [] };
    }

    const html = await response.text();
    const $ = cheerio.load(html);
    const table = $("table").first();

    if (!table.length) {
      return { ok: true, error: null, records: [] };
    }

    const records = [];
    const rows = table.find("tr");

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

    return { ok: true, error: null, records };
  } catch (err) {
    clearTimeout(timeoutId);
    const msg = err.name === "AbortError" ? "Request timed out while contacting source" : err.message;
    return { ok: false, error: msg, records: [] };
  }
}

function deduplicateRecords(list) {
  const seen = new Set();
  const unique = [];

  for (const item of list) {
    const mobileKey = normalizeMobileKey(item.mobile);
    const cnicKey = normalizeQuery(item.cnic);
    const key = `${mobileKey}|${cnicKey}`;

    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }
  return unique;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "GET") {
    return res.status(405).json({ status: false, message: "Only GET method is allowed" });
  }

  const rawQuery = req.query.num || req.query.query || req.query.cnic;
  const queryVal = normalizeQuery(rawQuery);

  if (!queryVal) {
    return res.status(400).json({
      status: false,
      message: "Please provide ?num= parameter (mobile number or 13-digit CNIC)"
    });
  }

  const initial = await querySource(queryVal);

  if (!initial.ok) {
    return res.status(502).json({
      status: false,
      message: initial.error
    });
  }

  if (initial.records.length === 0) {
    return res.status(404).json({
      status: false,
      message: "No record found"
    });
  }

  let finalRecords = [];
  let matchedCnics = [];

  if (!isCnic(queryVal)) {
    matchedCnics = [
      ...new Set(
        initial.records
          .map((r) => normalizeQuery(r.cnic))
          .filter((c) => isCnic(c))
      )
    ];

    const cnicRecords = [];
    for (const cnic of matchedCnics) {
      const cnicResult = await querySource(cnic);
      if (cnicResult.ok && cnicResult.records.length > 0) {
        cnicRecords.push(...cnicResult.records);
      }
    }

    // Agar CNIC se multi-data mil gaya to sirf wahi use karein, warna fallback mein initial record rakhein
    finalRecords = cnicRecords.length > 0 ? cnicRecords : initial.records;
  } else {
    matchedCnics = [queryVal];
    finalRecords = initial.records;
  }

  finalRecords = deduplicateRecords(finalRecords);

  return res.status(200).json({
    status: true,
    query: queryVal,
    type: isCnic(queryVal) ? "cnic" : "number",
    cnics: matchedCnics,
    count: finalRecords.length,
    data: finalRecords,
    developer: "Ramzan Ahsan"
  });
}
