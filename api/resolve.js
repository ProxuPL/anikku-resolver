import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';

const MEDIA_RE = /https?:\/\/[^"'\s<>]+?\.(?:m3u8|mp4)[^"'\s<>]*/;

async function fetchText(url, headers = {}) {
  const r = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA, Accept: '*/*', ...headers },
    redirect: 'follow',
  });
  return { status: r.status, body: await r.text() };
}

function pickMedia(text) {
  const m = MEDIA_RE.exec(text || '');
  return m ? m[0] : null;
}

// Straight HTTP attempts per known hoster; returns a direct media url or null.
async function resolveByHand(url) {
  const byse = /bysezoxexe\.com\/e\/([^\/?#]+)/.exec(url);
  if (byse) {
    const r = await fetchText(`https://bysezoxexe.com/api/videos/stream/${byse[1]}`, {
      Referer: url,
      Origin: 'https://bysezoxexe.com',
    });
    if (r.status === 200) {
      const u = pickMedia(r.body);
      if (u) return u;
      try {
        const j = JSON.parse(r.body);
        const src = (j.sources || j.urls || []).map((s) => s.url || s).find(Boolean);
        if (src) return src;
      } catch (_) {
        /* not json */
      }
    }
  }
  const r = await fetchText(url);
  return pickMedia(r.body);
}

// Headless Chromium fallback for Cloudflare/Turnstile-gated embeds.
async function resolveBrowser(url) {
  const browser = await puppeteer.launch({
    executablePath: await chromium.executablePath(),
    args: chromium.args,
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.setUserAgent(BROWSER_UA);
    let found = null;
    page.on('response', (res) => {
      const ct = res.headers()['content-type'] || '';
      const u = res.url();
      if (!found && (/\.m3u8(\?|$)|\.mp4(\?|$)/.test(u) || ct.includes('mpegurl') || ct.includes('mp4'))) found = u;
    });
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });
    if (!found) {
      found = await page.evaluate(() => {
        const v = document.querySelector('video');
        return v && (v.currentSrc || v.src) ? v.currentSrc || v.src : null;
      });
    }
    return found;
  } finally {
    await browser.close();
  }
}

export default async function handler(req, res) {
  const url = req.query.url;
  if (!url || !/^https?:\/\//.test(url)) return res.status(400).json({ error: 'missing or bad url' });
  let out = null;
  try {
    out = await resolveByHand(url);
  } catch (_) {
    /* fall through to browser */
  }
  if (!out) {
    try {
      out = await resolveBrowser(url);
    } catch (_) {
      /* give up */
    }
  }
  res.status(200).json({ url: out || url, embed: url, resolved: Boolean(out) });
}