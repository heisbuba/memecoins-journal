// Cloudflare Pages Function: /api/trades
const FIELD_TO_COLUMN = {
  Entry: "entry_at",
  Ticker: "ticker",
  Strategy: "strategy",
  MC: "mc",
  "Entry Size": "entry_size",
  Currency: "currency",
  SL: "sl",
  TP: "tp",
  RRR: "rrr",
  PnL: "pnl",
  Exit: "exit_at",
  "Exit MC": "exit_mc",
  Review: "review",
  Tags: "tags",
  Notes: "notes"
};

const CURRENCIES = ["USD", "NGN"];
// Entry and Exit: local wall-clock "YYYY-MM-DDTHH:MM" (datetime-local value)
const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const isDateTime = value => DATETIME_PATTERN.test(String(value ?? ""));

function toDbValue(field, value) {
  if (field === "Entry Size") {
    const amount = parseFloat(String(value ?? "").replace(/[^0-9.\-]/g, ""));
    return Number.isFinite(amount) ? amount : null;
  }
  if (field === "Currency") {
    const code = String(value ?? "").trim().toUpperCase();
    return CURRENCIES.includes(code) ? code : "USD";
  }
  if (field === "Entry" || field === "Exit") return isDateTime(value) ? String(value) : "";
  return String(value ?? "").slice(0, 20000);
}

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });

const guarded = handler => async context => {
  try {
    return await handler(context);
  } catch (error) {
    console.error(error);
    return jsonResponse({ error: "Server error" }, 500);
  }
};

export const onRequestGet = guarded(async ({ env }) => {
  const { results } = await env.DB.prepare("SELECT * FROM trades ORDER BY entry_at, id").all();
  return jsonResponse(
    results.map(row => {
      const trade = { id: row.id };
      for (const field in FIELD_TO_COLUMN) trade[field] = row[FIELD_TO_COLUMN[field]] ?? "";
      trade.beforeChart = row.before_image ?? "";
      trade.afterChart = row.after_image ?? "";
      return trade;
    })
  );
});

export const onRequestPost = guarded(async ({ env, request }) => {
  let requestBody;
  try {
    requestBody = await request.json();
  } catch {
    return jsonResponse({ error: "bad json" }, 400);
  }
  const validTrades = (requestBody.trades || []).slice(0, 2000).filter(trade => trade && isDateTime(trade.Entry) && trade.Ticker);
  const columns = Object.values(FIELD_TO_COLUMN);
  const insertStatement = env.DB.prepare(
    `INSERT INTO trades (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`
  );
  for (let i = 0; i < validTrades.length; i += 50) {
    await env.DB.batch(
      validTrades.slice(i, i + 50).map(trade =>
        insertStatement.bind(...Object.keys(FIELD_TO_COLUMN).map(field => toDbValue(field, trade[field])))
      )
    );
  }
  return jsonResponse({ added: validTrades.length });
});

export const onRequestDelete = guarded(async ({ env, request }) => {
  const id = +new URL(request.url).searchParams.get("id");
  if (!id) return jsonResponse({ error: "id required" }, 400);
  const charts = await env.DB.prepare("SELECT before_image, after_image FROM trades WHERE id=?").bind(id).first();
  await env.DB.prepare("DELETE FROM trades WHERE id=?").bind(id).run();
  const chartKeys = [charts?.before_image, charts?.after_image].filter(Boolean);
  if (chartKeys.length) await env.BUCKET.delete(chartKeys);
  return jsonResponse({ deleted: id });
});

export const onRequestPut = guarded(async ({ env, request }) => {
  const id = +new URL(request.url).searchParams.get("id");
  let requestBody;
  try {
    requestBody = await request.json();
  } catch {
    return jsonResponse({ error: "bad json" }, 400);
  }
  const trade = requestBody.trade;
  if (!id || !trade || !isDateTime(trade.Entry) || !trade.Ticker) {
    return jsonResponse({ error: "id, ticker and a valid entry date/time required" }, 400);
  }
  const fields = Object.keys(FIELD_TO_COLUMN);
  await env.DB.prepare(
    `UPDATE trades SET ${fields.map(field => FIELD_TO_COLUMN[field] + "=?").join(",")} WHERE id=?`
  )
    .bind(...fields.map(field => toDbValue(field, trade[field])), id)
    .run();
  return jsonResponse({ updated: id });
});
