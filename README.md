# The Tote Board

A personal calorie and protein ledger. You describe a meal in plain English —
dictated, usually — and it becomes line items with calories, protein, carbohydrate,
fat and fiber, totalled against your daily targets.

No framework, no build step, no server. Three files and an icon folder.
GitHub Pages serves it as-is.

---

## Deploying

1. Create a repository on GitHub. Private is fine — Pages works on private repos
   for personal accounts on paid plans; if yours is free, make it public. There is
   no secret in this code (see **Your API key** below).
2. Put the contents of this folder at the repository root.
3. **Settings → Pages → Build and deployment → Source: Deploy from a branch**,
   branch `main`, folder `/ (root)`. Save.
4. Wait a minute, then open `https://<your-username>.github.io/<repo>/`.

```
index.html
app.css
app.js
sw.js
manifest.webmanifest
.nojekyll
icons/
```

`.nojekyll` stops GitHub from running the files through Jekyll. Leave it there.

## First run

Open **Settings** and paste a Claude API key from
<https://console.anthropic.com/settings/keys>. Set your targets while you are there.

Then log something: tap the box, tap the mic on your keyboard, say what you ate,
tap **Log it**.

### Bringing over existing data

**Backup → Restore**, paste the *contents* of a full-backup JSON (not a file name),
tap Restore.

## Installing it as an app

- **iPhone / iPad:** open the page in Safari → Share → **Add to Home Screen**.
  Because the manifest belongs to your own site, the icon and the launch page are
  this app's, not somebody else's.
- **Mac / desktop Chrome:** install icon in the address bar.
- **Anywhere:** a plain bookmark works fine.

---

## Your API key

The key lives in `localStorage` in your browser and goes only to `api.anthropic.com`,
using Anthropic's `anthropic-dangerous-direct-browser-access` header. It is never
written into the repository, and it is deliberately stripped from every backup
export so you cannot leak it by pasting a backup somewhere.

That said, a key in a browser is a key in a browser. Anyone with access to your
unlocked device can read it from devtools. Two sensible precautions:

- Use a key created for this app alone, so you can revoke it without affecting
  anything else.
- Set a monthly spend limit on it in the Console.

Cost is small. A logged meal is roughly 500 input and 400 output tokens — a fraction
of a cent on either model. Note this is **API billing**, which is separate from a
Claude.ai subscription.

## Where your data lives

In `localStorage`, on the device you logged it on. That has one real consequence:

**It does not sync between your phone and your laptop.**

There is no server to sync through, which is also why there is nothing to pay for
and nothing to break. If you log on both, export from one and restore into the other
periodically, or pick one device as the system of record.

Clearing site data wipes it. So does "Remove Website Data" on iOS. Export monthly —
**Backup → Full backup → Copy** — and keep the JSON in iCloud Drive.

## Changing the code

Edit, commit, push. Pages redeploys in about a minute.

One thing to remember: `sw.js` caches the app shell so it works offline, which means
an unchanged `CACHE` name will keep serving the old `app.js` to devices that already
visited. **Bump `CACHE` in `sw.js`** (`tote-board-v1` → `v2`, …) whenever you change
`index.html`, `app.css` or `app.js`. Your logged data is untouched by this — it lives
in `localStorage`, not in the cache.

## What the numbers mean

Estimates, not measurements. A language model's guess at "a big handful of arugula"
carries real error, and self-reported intake generally runs below actual regardless
of who is doing the reporting.

This matters less than it sounds. If your logging bias is *consistent*, it cancels
out of the thing you actually care about — the **Measured maintenance** figure under
14 days, which regresses your weight against time and adds the implied caloric rate
to your average logged intake. That gives you a maintenance number derived from you
rather than from a population equation. It needs about three weeks of data before it
will show anything.

Favorites exist for the same reason: star a recurring item on the tape and it gets
fixed numbers thereafter instead of being re-estimated each time. Twenty favorites
will cover most of what most people eat, which removes most of the variance.

## License

Yours. Do what you like with it.
