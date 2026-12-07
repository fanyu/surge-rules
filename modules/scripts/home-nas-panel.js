/**
 * Home LAN & NAS Status Panel Script for Surge (iOS & macOS)
 * 极简 Apple 风格三行对齐面板，与 HomeNet Panel 组成「一外一内」双卡对称：
 *   Title: Home · 局域网直连/Tailnet · 正常/异常
 *   Row 1: 回家通道　NAS 延迟 · Caddy 状态
 *   Row 2: NAS 体征　CPU 温度 · 双盘温度 · 磁盘余量
 *   Row 3: 证书健康　*.home 剩余天数 · 内存占比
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

function fetchHomeStatus(url, policy) {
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

(async () => {
  const args = parseArgs(typeof $argument !== "undefined" ? $argument : "");
  const homeSsidKey = args.home_ssid || "Home";
  const statusUrl = args.url || "";
  const policy = args.policy || "Home";

  const wifiSsid = ($network && $network.wifi && $network.wifi.ssid) || "";
  const isHome = Boolean(wifiSsid && wifiSsid.indexOf(homeSsidKey) !== -1);
  const viaLabel = isHome ? "局域网直连" : "Tailnet";

  if (!statusUrl) {
    $done({
      title: `Home · ${viaLabel}`,
      content: "回家通道　未配置状态地址",
      icon: "house.fill",
      "icon-color": "#FF9F0A",
    });
    return;
  }

  const res = await fetchHomeStatus(statusUrl, policy);

  if (!res.ok || !res.data) {
    $done({
      title: `Home · ${viaLabel} · 离线`,
      content: [
        `回家通道　NAS 不可达 (${res.ms} ms)`,
        "NAS 体征　等待恢复",
        "证书健康　--",
      ].join("\n"),
      icon: "house.fill",
      "icon-color": "#FF453A",
    });
    return;
  }

  const d = res.data;
  const stale = typeof d.ts === "number" && Date.now() / 1000 - d.ts > 300;
  const certDays = typeof d.cert_days === "number" ? Math.round(d.cert_days) : null;
  const memPct = typeof d.mem_pct === "number" ? Math.round(d.mem_pct) : null;
  const diskPct = typeof d.disk_pct === "number" ? Math.round(d.disk_pct) : null;
  const freeStr =
    typeof d.disk_free_gb === "number"
      ? d.disk_free_gb >= 1000
        ? `${(d.disk_free_gb / 1024).toFixed(1)}T`
        : `${Math.round(d.disk_free_gb)}G`
      : "--";
  const cpuStr = typeof d.cpu_temp === "number" ? `${Math.round(d.cpu_temp)}°` : "--";
  const diskTempStr =
    d.sda_temp != null && d.sdb_temp != null ? `${d.sda_temp}/${d.sdb_temp}°` : "--";

  const overallOk = d.overall === "healthy" && !stale && (certDays === null || certDays >= 14);
  const stateLabel = stale
    ? "数据过期"
    : d.overall === "healthy"
      ? "正常"
      : d.overall === "degraded"
        ? "降级"
        : "异常";

  const row1 = `回家通道　NAS ${res.ms} ms · Caddy ${d.caddy_online ? "正常" : "异常"}`;
  const row2 = `NAS 体征　CPU ${cpuStr} · 盘 ${diskTempStr} · 余 ${freeStr}`;
  const row3 = `证书健康　*.home 余 ${certDays != null ? certDays : "--"} 天 · 内存 ${memPct != null ? memPct : "--"}%`;

  let iconColor = "#30D158";
  if (d.overall === "critical" || !d.caddy_online) {
    iconColor = "#FF453A";
  } else if (!overallOk || (diskPct != null && diskPct >= 85)) {
    iconColor = "#FF9F0A";
  }

  $done({
    title: `Home · ${viaLabel} · ${stateLabel}`,
    content: [row1, row2, row3].join("\n"),
    icon: "house.fill",
    "icon-color": iconColor,
  });
})();
