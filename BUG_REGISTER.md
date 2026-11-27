# Creator Utility Lab — Bug Register

QA date: 27 November 2026 (coordinator pass, after Builders A/B/C completed).
Local test command: `python3 /tmp/qa_cul.py` — serves the site on 127.0.0.1:8766 in-process and checks every HTML page (HTTP 200, exactly one H1, title, meta description, canonical, no `noindex` in HTML), every local link, every sitemap URL, robots.txt, `_headers`, all inline scripts via `node --check`, page size <200KB, and no external resource loads. Re-run the same command after any fix.
Note: `TEMPLATE.md` was moved out of `site/` to `hidden_files/TEMPLATE.md` during QA so an internal build doc is not published.

## Open — none critical

| # | Bug | Severity | Reproduction | Fix | Retest |
|---|---|---|---|---|---|
| 1 | ~~`_headers` contains the Cloudflare recipe noindexing `https://creator-utility-lab.pages.dev/*`. Correct only with a custom domain; if launch is on `*.pages.dev` alone, production is excluded from search.~~ **FIXED 27 Nov 2026 (parent pass):** the pages.dev noindex rule was removed from `site/_headers` — launch is pages.dev-only, so noindexing it would have excluded production from search (the SocialGrabber trap). A comment in `_headers` records when to re-add it (only if a custom domain is added later). | High (launch trap, not a current defect) | Read `site/_headers`; see also `DEPLOYMENT.md` | Rule deleted; `_headers` now carries security headers only | `grep -i noindex site/_headers` — no match; full QA re-run after fix (see below) |
| 2 | ~~Contact email `hello@creator-utility-lab.pages.dev` is not a working mailbox.~~ **FIXED 27 Nov 2026 (post-deploy):** contact address replaced with the owner's real address `hamadkhanmarwat33@gmail.com` in `site/contact.html` (mailto link + submit note); placeholder warning removed. | Medium | `site/contact.html` (mailto link) | Real address supplied by owner (his public GitHub/Google address) and pushed; Cloudflare auto-deploys on push | Page re-read after fix; mailto + note now show the real address |
| 6 | **CRITICAL — CSP `script-src 'self'` blocked every inline script, so ALL 12 tools were dead on the live site** (typing, Load example, Copy all did nothing; count stayed "Type a title to see the count."). jsdom smoke test + `node --check` could NOT catch this: jsdom does not enforce CSP, syntax was fine. | Critical | Live site, Title Checker, 27 Nov 2026 ~17:02 PKT: fresh load + reload in cloud browser, typed "Hillsborough — 97 Lives, 27 Years for the Truth" keystroke-by-keystroke, count never updated; Load example left box empty; Copy produced no toast; `common.js` loaded fine (external, 'self') | **FIXED 27 Nov 2026:** added `'unsafe-inline'` to `script-src` in `site/_headers` (all tool logic is first-party inline scripts; site has no server/login/cookies/stored user content, so no injection vector). Long-term: move inline scripts to external .js files, then remove 'unsafe-inline' — only after live-browser testing. | **VERIFIED LIVE 27 Nov ~17:05 PKT:** hard refresh, Load example → 61/100, Hillsborough title typed keystroke-by-keystroke → 47/100, 53 left, Words 9, No warnings; Copy → "Copied to clipboard" toast. Also fixed in same pass: example text wrongly said 64 characters (actual 61) + a wrong caps-warning claim — corrected to 61, caps claim removed. |

## Fixed during QA (27 Nov 2026)

| # | Bug | Severity | Reproduction | Fix | Retest |
|---|---|---|---|---|---|
| 3 | `TEMPLATE.md` (internal build doc) sat in `site/` and would have been published at `/TEMPLATE.md`. | Low | `ls site/` | Moved to `hidden_files/TEMPLATE.md` | `ls site/` — gone; no page links to it |
| 4 | Contact page presented the placeholder address without saying it does not work. | Medium | `site/contact.html` before fix | Added explicit placeholder warning in the page body and in the submit-note script | Re-read page; warning present in both places |
| 5 | QA script flagged "SEO score" / "predicted CTR" on 6 pages. | False positive — not a bug | `grep -i "SEO score"` | No fix needed: every occurrence is an honest disclaimer ("this site has no SEO score…", "predicts no click-through rate"), which is required language | **Parent-verified 27 Nov 2026:** read all 6 occurrences in context — all are disclaimers stating the site gives no such score/prediction. Genuine false positives. |

## Builder-reported caveats (carried, not re-found)

- Builders A/B/C could not run a live-browser click-through (subagents cannot drive a browser). JS was syntax-checked (`node --check`, 13 inline scripts, all pass) and logic spot-checked (600 words ÷ 150 wpm = 240 s; median 11,000, ratio 2.18×; GCD 3840×2160 → 16:9; planner deadlines 20 Dec − 7/4/2 days = 13/16/18 Dec). A parent-side rendered smoke test of upload flows and planner/checklist localStorage persistence is still recommended before launch.
- Duration calculator: SAY-only mode with an empty script counts 0 words rather than erroring; covered by the "enter a script first" guard. Acceptable.

## QA results summary (27 Nov 2026)

- 33 HTML pages, all HTTP 200; exactly one H1 each; title + meta description + canonical on all.
- All local links resolve; all 32 sitemap URLs return 200; robots.txt 200 (`Allow: /`, Sitemap line, no noindex).
- No `noindex` in any HTML page. No external resource loads (only canonical/OG self-URLs and support.google.com / youtube.com links).
- 13 inline scripts pass `node --check`. All pages <200KB (site total 388KB; tool pages 4.3–15.4KB).
- No fake buttons, no fake AI, no SEO/ranking/volume claims found (only the honest disclaimers above).
- No critical errors open. **DEPLOYED 27 Nov 2026:** https://creator-utility-lab.pages.dev (Cloudflare Pages, Production, branch main).

## Parent verification (27 Nov 2026, independent re-run after the `_headers` fix)

- Re-ran `hidden_files/qa_cul.py` (copy of the coordinator's script, kept in the goal folder so `/tmp` wipes cannot lose it): 33/33 pages 200, robots 200, sitemap 32 URLs, `_headers` pages.dev exclusion rule: **False**, security headers present, 13 inline scripts pass, logic checks pass (600w/150wpm = 240s; median 11,000, ratio 2.18×; 3840×2160 → 16:9). Only failures are the 6 disclaimer false positives in bug #5, verified in context by the parent.
- Rendered smoke test (`/tmp/cul-smoke/smoke.js`, jsdom with real JS execution, `common.js` inlined as a real browser loads it, canvas stubbed): **20/20 PASS** across all 12 tools — title 110-char over-limit warning, duration 600 words = 4:00, tag count + table, checklist tick → progress change + localStorage save, planner add video 20 Dec 2026 → deadlines 13/16/18 Dec + localStorage save, chapter formatter keeps all 3 chapters, aspect 16:9, outlier 2.18×, description builder output + char count, thumbnail preview sample renders, thumbnail size example verdict, readability 3 slots. Two first-run failures were test-harness artefacts (jsdom not loading external `common.js`; textarea `.value` vs `.textContent`) — not site bugs; fixed in the harness and re-run green. One genuine catch fixed by the parent in this pass: bug #1, the `_headers` pages.dev exclusion rule (see above).
- Mobile: every page carries a viewport meta tag; CSS has responsive breakpoints (nav collapses, two-column grids go single-column below 720px).
- Remaining open item: bug #2, contact email placeholder — needs the owner to supply a real address. Page already warns visitors plainly, so it does not block launch.
