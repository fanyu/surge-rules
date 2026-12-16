/**
 * State Grid Electricity Panel Script for Surge (iOS)
 * 极简 Apple 风格四行对齐面板，复用 HomeNet 内网状态 JSON（零 MITM / 零 BoxJs）：
 *   Title: 网上国网 · MM-DD
 *   Row 1: 余额　¥186.4 · 约37天
 *   Row 2: 昨日　10.34度 · 峰7.3/谷3.1
 *   Row 3: 七日　74.2度 · 均10.6度
 *   Row 4: 上月　352度 · ¥168.5
 */

function parseArgs(str) {
  const out = {};
  if (!str) return out;
  for (const part of String(str).split("&")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = decodeURIComponent(part.slice(0, idx).trim());
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      out[k] = v;
    }
  }
  return out;
}

function fetchJson(url, policy) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    $httpClient.get({ url, policy, timeout: 5 }, (err, resp, data) => {
      const ms = Date.now() - t0;
      if (err || !resp || resp.status !== 200 || !data) {
        resolve({ ok: false, ms, data: null });
        return;
      }
      try {
        resolve({ ok: true, ms, data: JSON.parse(data) });
      } catch (_) {
        resolve({ ok: false, ms, data: null });
      }
    });
  });
}

function fmtNum(v, decimals) {
  if (typeof v !== "number" || !isFinite(v)) return "--";
  const s = v.toFixed(decimals);
  return decimals > 0 ? s.replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1") : s;
}

(async () => {
  const args = parseArgs(typeof $argument !== "undefined" ? $argument : "");
  const statusUrl = args.url || "";
  const policy = args.policy || "Home";

  if (!statusUrl) {
    $done({
      title: "网上国网",
      content: "状态　未配置内网状态地址",
      icon: "bolt.fill",
      "icon-color": "#FF9F0A",
    });
    return;
  }

  const res = await fetchJson(statusUrl, policy);
  const e = res.ok && res.data ? res.data.electricity : null;

  if (!res.ok || !e || typeof e.balance !== "number") {
    $done({
      title: "网上国网 · 离线",
      content: [
        `余额　NAS 不可达 · ${res.ms}ms`,
        "昨日　--",
        "七日　--",
        "上月　--",
      ].join("\n"),
      icon: "bolt.fill",
      "icon-color": "#FF453A",
    });
    return;
  }

  const bal = e.balance;
  const dateShort = e.last_date ? String(e.last_date).slice(5) : "最新";

  // Estimate remaining days using 7-day average usage & last month's effective unit price
  let estPart = "";
  if (
    bal > 0 &&
    typeof e.recent_7d_usage === "number" &&
    e.recent_7d_usage > 0 &&
    typeof e.daily_count === "number" &&
    e.daily_count > 0
  ) {
    const avgDailyKwh = e.recent_7d_usage / e.daily_count;
    const unitPrice =
      typeof e.month_charge === "number" &&
      typeof e.month_usage === "number" &&
      e.month_usage > 0
        ? e.month_charge / e.month_usage
        : 0.5;
    const estDays = Math.round(bal / (avgDailyKwh * unitPrice));
    if (estDays > 0 && estDays < 9999) {
      estPart = ` · 约${estDays}天`;
    }
  }

  const row1 = `余额　¥${fmtNum(bal, 2)}${estPart}`;

  const peakStr = typeof e.last_peak === "number" ? fmtNum(e.last_peak, 1) : null;
  const valleyStr = typeof e.last_valley === "number" ? fmtNum(e.last_valley, 1) : null;
  const touPart =
    peakStr !== null && valleyStr !== null ? ` · 峰${peakStr}/谷${valleyStr}` : "";
  const row2 = `昨日　${fmtNum(e.last_usage, 2)}度${touPart}`;

  const days = typeof e.daily_count === "number" && e.daily_count > 0 ? e.daily_count : 7;
  const total7d = typeof e.recent_7d_usage === "number" ? e.recent_7d_usage : null;
  const row3 =
    total7d !== null
      ? `七日　${fmtNum(total7d, 1)}度 · 均${fmtNum(total7d / days, 1)}度`
      : "七日　--";

  const monthKwh = typeof e.month_usage === "number" ? `${fmtNum(e.month_usage, 0)}度` : "--";
  const monthCost = typeof e.month_charge === "number" ? `¥${fmtNum(e.month_charge, 1)}` : "--";
  const row4 = `上月　${monthKwh} · ${monthCost}`;

  let iconColor = "#30D158";
  if (bal < 20) {
    iconColor = "#FF453A";
  } else if (bal < 50) {
    iconColor = "#FF9F0A";
  }

  $done({
    title: `网上国网 · ${dateShort}`,
    content: [row1, row2, row3, row4].join("\n"),
    icon: "bolt.fill",
    "icon-color": iconColor,
  });
})();
