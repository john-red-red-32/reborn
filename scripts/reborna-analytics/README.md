# Reborna / Google-native search intelligence

Free replacement for Windsor.ai's Search Console + GA4 reporting pipeline.

## Destination

Private Google Sheet: open the Reborna Search Intelligence workbook in the connected owner's Drive.

## One-time Google authorisation

1. Open the Sheet and choose **Extensions → Apps Script**.
2. Replace the editor's `Code.gs` with the contents of **Code.gs** in this directory.
3. Choose **Project Settings** (gear icon), tick **Show "appsscript.json" manifest file in editor**, then paste the supplied `appsscript.json` into that manifest.
4. Save both files. Select **`installReborna`** from the function dropdown and press **Run**. Review and approve Google's OAuth consent using an account that can read `sc-domain:reborna.co` and GA4 property `559095900`.
5. Read the `Run Log` sheet. Import errors are source-specific. The schedule then refreshes the most recent complete days automatically each morning (Europe/London timezone).

**Important:** The account authorising Apps Script must have read access to both the Search Console domain property and the GA4 property. Grant access to the account that owns this workbook if necessary. Google APIs may need to be enabled for the Apps Script project's Google Cloud project if the first attempt reports an API-disabled error.

## Data and interpretation

- `GSC Daily`, `GSC Pages`, `GSC Queries`, `GSC Countries`: Search Console clicks, impressions, CTR and position. The API withholds some low-volume/anonymised queries. Data is fetched with `dataState: final` and a 3-day safety lag; Monday's report must not call the immediately preceding seven days a *complete* Google week if Sunday's GSC data is not yet available.
- `GA4 Daily`, `GA4 Pages`, `GA4 Countries`, `GA4 Weekly`: user/session/pageview figures (subject to consent mode and Google data processing); GA4 metrics are not interchangeable with Cloudflare analytics.
- `Cloudflare Weekly`: historical Cloudflare browser estimates previously verified via the connected account, separated from raw bot-mixed requests; future records can be added by the ChatGPT reporting task.
- `Overview`: weekly comparisons calculated from the Google sources. Blank means uncollected, not zero. Check completeness before using a comparison.
- `Run Log`: per-source success or error messages, no Google credentials logged.

## Security and operations

Only Google OAuth is used. No Google API keys, service-account JSON or long-lived Cloudflare tokens need to be entered into a spreadsheet or committed to GitHub. The importer writes only the bound private reporting workbook. Running it repeatedly replaces the refreshed date window, avoiding duplicate records. It installs one daily trigger and does **not** send automated emails.

## Maintenance

The script is version-controlled in this repository. If the GA4 Data API or Search Console API returns an API-disabled error, enable that API for the Google Cloud project behind this Apps Script (Google's own console), then run `refreshRebornaHistorical` again.

Weekly GA4 active/total users are queried over each full week separately. Daily unique-user counts must never be summed and presented as unique people for a whole week.
