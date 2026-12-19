import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';

const MEDIA_RE = /https?:\/\/[^"'\s<>]+?\.(?:m3u8|mp4)[^"'\s<>]*/;

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const EKINO_SITEKEY = '0x4AAAAAAAFuHEOflkh2qqPw';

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
    await page.setUserAgent(DESKTOP_UA);
    await page.setViewport({ width: 1280, height: 800 });
    // Turnstile api.js woła onload=hCaptchaCallback; strona ekino definiuje go w skrypcie,
    // który pada na jQuery. Wstrzykujemy własny z ponawianym renderem, żeby widget w ogóle powstał.
    await page.evaluateOnNewDocument((sitekey) => {
      window.hCaptchaCallback = function () {
        const iv = setInterval(() => {
          try {
            if (!window.turnstile || !document.getElementById('gcaptcha')) return;
            clearInterval(iv);
            window.turnstile.render('#gcaptcha', {
              sitekey,
              callback: (token) => {
                fetch('/watch/verify.php', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                  body: 'verify=' + encodeURIComponent(token),
                }).then(() => location.reload());
              },
            });
          } catch (e) {}
        }, 300);
      };
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      window.chrome = { runtime: {}, loadTimes: () => ({}), csi: () => ({}) };
      Object.defineProperty(navigator, 'languages', { get: () => ['pl-PL', 'pl', 'en-US', 'en'] });
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    }, EKINO_SITEKEY);
    let found = null;
    const seen = [];
    page.on('response', (res) => {
      const u = res.url();
      seen.push(u);
      if (found) return;
      if (/\.m3u8(\?|$)|\.mp4(\?|$)/.test(u)) {
        found = u;
        return;
      }
      if (/\/api\/videos\/(stream|.*settings|.*details)/.test(u)) {
        res.text().then((t) => {
          if (found) return;
          const m = MEDIA_RE.exec(t);
          if (m) {
            found = m[0];
            return;
          }
          try {
            const j = JSON.parse(t);
            found = (j.sources || j.urls || []).map((s) => s.url || s).find(Boolean) || j.url || j.file || j.src || null;
          } catch (_) {
            /* not json */
          }
        }).catch(() => {});
      }
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    for (let i = 0; i < 20 && !found; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const f = page.frames().find((fr) => fr.url().includes('challenges.cloudflare.com'));
      if (f) {
        await f
          .evaluate(() => {
            const el = document.querySelector('input[type="checkbox"]') || document.body;
            if (el) el.click();
          })
          .catch(() => {});
      }
      if (!found)
        await page.evaluate(() => {
          document.querySelectorAll('video').forEach((v) => v.play().catch(() => {}));
        }).catch(() => {});
    }
    if (!found) {
      found = await page.evaluate(() => {
        const v = document.querySelector('video');
        return v && (v.currentSrc || v.src) ? v.currentSrc || v.src : null;
      });
    }
    return { url: found, seen };
  } finally {
    await browser.close();
  }
}

export default async function handler(req, res) {
  const url = req.query.url;
  if (!url || !/^https?:\/\//.test(url)) return res.status(400).json({ error: 'missing or bad url' });
  let out = null;
  let err = null;
  try {
    out = await resolveByHand(url);
  } catch (e) {
    err = `hand: ${e && e.message}`;
  }
  let seen = null;
  if (!out) {
    try {
      const b = await resolveBrowser(url);
      out = b.url;
      seen = b.seen;
    } catch (e) {
      err = `${err || ''} browser: ${e && e.message}`;
    }
  }
  res.status(200).json({ url: out || url, embed: url, resolved: Boolean(out), err, seen: seen ? seen.slice(-40) : null });
}
