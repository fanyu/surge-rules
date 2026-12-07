/**
 * HomeNet Surge Panel Script (iOS & macOS)
 * 显示：当前内外网轨道 / Failover 落点 / AI 实际出口 IP 验真 / 三路中转 RTT / 机场剩余流量
 * 点击面板刷新按钮时自动执行一次 DNS 缓存清理。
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
    const t0 = Date.now();
    $httpClient.get(
      { url: "https://1.1.1.1/cdn-cgi/trace", policy, timeout: 4 },
      (err, resp, data) => {
        const ms = Date.now() - t0;
        if (err || !data) {
          resolve({ ok: false, ms, ip: null, loc: null });
          return;
        }
        const mIp = data.match(/^ip=(.+)$/m);
        const mLoc = data.match(/^loc=(.+)$/m);
        resolve({
          ok: true,
          ms,
          ip: mIp ? mIp[1].trim() : null,
          loc: mLoc ? mLoc[1].trim() : null,
        });
      }
    );
  });
}

function probeRTT(policy) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    $httpClient.get(
      { url: "http://cp.cloudflare.com/generate_204", policy, timeout: 4 },
      (err, resp) => {
        const ms = Date.now() - t0;
        if (err || !resp || resp.status >= 400) {
          resolve(null);
        } else {
          resolve(ms);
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
      if (mRem || mExp) {
        const parts = [];
        if (mRem) parts.push(`余 ${mRem[1]}`);
        if (mExp) parts.push(`至 ${mExp[1]}`);
        return parts.join(" · ");
      }
      return name;
    }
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

  // Network mode detection
  const wifiSsid = ($network && $network.wifi && $network.wifi.ssid) || "";
  const isHome = Boolean(wifiSsid && wifiSsid.indexOf(homeSsidKey) !== -1);
  const netLabel = isHome
    ? `🏠 Home (${wifiSsid})`
    : wifiSsid
      ? `☕ Away (${wifiSsid})`
      : "📶 Away (5G)";

  // Run local API queries + parallel network probes
  const [failoverSel, proxySel, allGroups, aiTrace, rttOci2, rttOci1, rttGcp] = await Promise.all([
    httpAPI("GET", "/v1/policy_groups/select?group_name=Failover"),
    httpAPI("GET", "/v1/policy_groups/select?group_name=Proxy"),
    httpAPI("GET", "/v1/policy_groups"),
    probeTrace("AI"),
    probeRTT(pOci2),
    probeRTT(pOci1),
    probeRTT(pGcp),
  ]);

  const proxyTarget = (proxySel && proxySel.policy) || "Failover";
  const failoverTarget = (failoverSel && failoverSel.policy) || "Oracle";
  const routeSummary =
    proxyTarget === "Failover" ? `兜底: ${failoverTarget}` : `手动: ${proxyTarget}`;

  // AI exit IP verification
  let aiLine = "AI 出口: 探测超时";
  let aiStatus = "err"; // ok | warn | err
  if (aiTrace.ok && aiTrace.ip) {
    const loc = aiTrace.loc ? `${aiTrace.loc} · ` : "";
    if (expectedAiIp) {
      if (aiTrace.ip === expectedAiIp) {
        aiLine = `AI 出口: ${aiTrace.ip} (${loc}✅ 固定IP)`;
        aiStatus = "ok";
      } else {
        aiLine = `AI 出口: ${aiTrace.ip} (${loc}⚠️ IP已变动)`;
        aiStatus = "warn";
      }
    } else {
      aiLine = `AI 出口: ${aiTrace.ip} (${loc}${aiTrace.ms}ms)`;
      aiStatus = "ok";
    }
  }

  const fmtRtt = (v) => (v !== null ? `${v}ms` : "超时");
  const rttLine = `中转: OCI2 ${fmtRtt(rttOci2)} · OCI1 ${fmtRtt(rttOci1)} · GCP ${fmtRtt(rttGcp)}`;

  const quota = parseQuotaFromPolicyGroups(allGroups);
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const tailNote = isManual ? `DNS已清 ${hh}:${mm}` : `${hh}:${mm}`;
  const quotaLine = quota ? `机场: ${quota} · ${tailNote}` : `更新: ${tailNote}`;

  const degraded =
    aiStatus === "warn" ||
    (proxyTarget === "Failover" && failoverTarget !== "Oracle") ||
    rttOci2 === null;

  let icon = "checkmark.shield.fill";
  let iconColor = "#34C759";
  if (aiStatus === "err") {
    icon = "xmark.shield.fill";
    iconColor = "#FF3B30";
  } else if (degraded) {
    icon = "exclamationmark.shield.fill";
    iconColor = "#FF9500";
  }

  $done({
    title: "HomeNet 状态",
    content: [`轨道: ${netLabel} · ${routeSummary}`, aiLine, rttLine, quotaLine].join("\n"),
    icon,
    "icon-color": iconColor,
  });
})();
