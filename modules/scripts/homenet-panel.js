/**
 * HomeNet Surge Panel Script (iOS & macOS)
 * 极简 Apple 风格三行对齐面板：
 *   Title: HomeNet · 在家/5G/外网 · 当前主力路由
 *   Row 1: 固定出口　AI 真实出口 IP · 地区（结合 AI 策略组智能验真，手动切 GCP 不误报）
 *   Row 2: 中转延迟　Surge 原生测速 + 缺失项兜底探测 (ms)
 *   Row 3: 机场余量　剩余流量 · 到期日
 * 点击面板刷新按钮时自动清理 DNS 缓存。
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

function httpAPI(method, path, body) {
  return new Promise((resolve) => {
    try {
      $httpAPI(method, path, body || null, (res) => resolve(res || {}));
    } catch (_) {
      resolve({});
    }
  });
}

function probeTrace(policy) {
  return new Promise((resolve) => {
    $httpClient.get(
      { url: "https://1.1.1.1/cdn-cgi/trace", policy, timeout: 4 },
      (err, _resp, data) => {
        if (err || !data) {
          resolve({ ok: false, ip: null, loc: null });
          return;
        }
        const mIp = data.match(/^ip=(.+)$/m);
        const mLoc = data.match(/^loc=(.+)$/m);
        resolve({
          ok: true,
          ip: mIp ? mIp[1].trim() : null,
          loc: mLoc ? mLoc[1].trim() : null,
        });
      }
    );
  });
}

function probeDirectRTT(policy) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    $httpClient.get(
      { url: "http://cp.cloudflare.com/generate_204", policy, timeout: 3 },
      (err, resp) => {
        if (err || !resp || resp.status >= 400) {
          resolve(null);
        } else {
          resolve(Date.now() - t0);
        }
      }
    );
  });
}

function parseQuotaFromPolicyGroups(groups) {
  const ss = groups && groups.Shadowsocks;
  if (!Array.isArray(ss)) return null;
  for (const item of ss) {
    const name = item && item.name ? String(item.name) : "";
    if (/剩余|到期|流量|GB|TB/i.test(name)) {
      const mRem = name.match(/剩余(?:流量)?\s*([0-9.]+\s*[GMKT]?B)/i);
      const mExp = name.match(/到期(?:时间)?\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/);
      if (mRem && mExp) return `${mRem[1]} · ${mExp[1]}`;
      if (mRem) return mRem[1];
      return name;
    }
  }
  return null;
}

function pickRtt(testRes, policyName) {
  const item = testRes && testRes[policyName];
  if (!item || typeof item !== "object") return null;
  if (typeof item.receive === "number" && item.receive > 0) return Math.round(item.receive);
  if (typeof item["round-one-total"] === "number" && item["round-one-total"] > 0) {
    return Math.round(item["round-one-total"]);
  }
  return null;
}

(async () => {
  const args = parseArgs(typeof $argument !== "undefined" ? $argument : "");
  const homeSsidKey = args.home_ssid || "Home";
  const expectedAiIp = args.ai_ip || "";
  const pOci2 = args.oci2 || "🇯🇵OCI2-Relay";
  const pOci1 = args.oci1 || "🇯🇵OCI1-Relay";
  const pGcp = args.gcp || "🇺🇸GCP-Relay";

  const isManual = typeof $trigger !== "undefined" && $trigger === "button";
  if (isManual) {
    await httpAPI("POST", "/v1/dns/flush");
  }

  const wifiSsid = ($network && $network.wifi && $network.wifi.ssid) || "";
  const isHome = Boolean(wifiSsid && wifiSsid.indexOf(homeSsidKey) !== -1);
  const modeLabel = isHome ? "在家" : wifiSsid ? "外网" : "5G";

  const [failoverSel, proxySel, aiSel, allGroups, aiTrace, rttRes] = await Promise.all([
    httpAPI("GET", "/v1/policy_groups/select?group_name=Failover"),
    httpAPI("GET", "/v1/policy_groups/select?group_name=Proxy"),
    httpAPI("GET", "/v1/policy_groups/select?group_name=AI"),
    httpAPI("GET", "/v1/policy_groups"),
    probeTrace("AI"),
    httpAPI("POST", "/v1/policies/test", {
      policy_names: [pOci2, pOci1, pGcp],
      url: "http://cp.cloudflare.com/generate_204",
    }),
  ]);

  // Fill any cold-miss RTT via quick direct probe so panel rarely shows "--"
  let r2 = pickRtt(rttRes, pOci2);
  let r1 = pickRtt(rttRes, pOci1);
  let rg = pickRtt(rttRes, pGcp);
  const fallbacks = [];
  if (r2 === null) fallbacks.push(probeDirectRTT(pOci2).then((v) => { r2 = v; }));
  if (r1 === null) fallbacks.push(probeDirectRTT(pOci1).then((v) => { r1 = v; }));
  if (rg === null) fallbacks.push(probeDirectRTT(pGcp).then((v) => { rg = v; }));
  if (fallbacks.length) await Promise.all(fallbacks);

  const proxyTarget = (proxySel && proxySel.policy) || "Failover";
  const failoverTarget = (failoverSel && failoverSel.policy) || "Oracle";
  const aiTarget = (aiSel && aiSel.policy) || "OCI2";
  const activeRoute = proxyTarget === "Failover" ? failoverTarget : proxyTarget;

  const titleParts = ["HomeNet", modeLabel, activeRoute];
  if (isManual) titleParts.push("DNS已清");
  const title = titleParts.join(" · ");

  // Row 1: Smart AI exit verification (aware of manual AI group selection)
  let row1 = "固定出口　探测超时";
  let aiStatus = "err";
  if (aiTrace.ok && aiTrace.ip) {
    const loc = aiTrace.loc ? ` · ${aiTrace.loc}` : "";
    if (aiTarget !== "OCI2") {
      row1 = `手动出口　${aiTrace.ip}${loc}`;
      aiStatus = "ok";
    } else if (expectedAiIp && aiTrace.ip !== expectedAiIp) {
      row1 = `出口变动　${aiTrace.ip}${loc}`;
      aiStatus = "warn";
    } else {
      row1 = `固定出口　${aiTrace.ip}${loc}`;
      aiStatus = "ok";
    }
  }

  // Row 2: Relay latencies in ms
  const fmt = (v) => (v !== null ? `${v}` : "--");
  const row2 = `中转延迟　O2 ${fmt(r2)} · O1 ${fmt(r1)} · US ${fmt(rg)} ms`;

  // Row 3: Airport quota
  const quota = parseQuotaFromPolicyGroups(allGroups);
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const row3 = quota ? `机场余量　${quota}` : `更新时间　${hh}:${mm}`;

  const degraded =
    aiStatus === "warn" ||
    (proxyTarget === "Failover" && failoverTarget !== "Oracle") ||
    r2 === null;

  let icon = "checkmark.shield.fill";
  let iconColor = "#30D158";
  if (aiStatus === "err") {
    icon = "xmark.shield.fill";
    iconColor = "#FF453A";
  } else if (degraded) {
    icon = "exclamationmark.shield.fill";
    iconColor = "#FF9F0A";
  }

  $done({
    title,
    content: [row1, row2, row3].join("\n"),
    icon,
    "icon-color": iconColor,
  });
})();
