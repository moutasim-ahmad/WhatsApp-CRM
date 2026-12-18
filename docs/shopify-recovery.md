# Abandoned-checkout recovery over WhatsApp

Each CRM account (tenant) connects its own WhatsApp Business number
(Settings → WhatsApp) and its own store. Follow-ups are sent **from the
tenant's own WABA with the tenant's own access token**, so Meta bills the
tenant directly. The platform operator never pays per message.

```
Shopify ──checkouts/create|update──▶ /api/shopify/webhooks ─┐
Any store ──POST /api/v1/checkouts──────────────────────────┤
                                                            ▼
                                             abandoned_checkouts (per account)
                                                            │ next_run_at
cron every 5 min ──▶ /api/recovery/cron ──▶ claim_due_checkouts (lease)
                                                            │
                                 tenant's WABA ◀── template send (+ inbox message)
Shopify ──orders/create──▶ webhooks ──▶ status = recovered, sequence stops
```

## Operator setup (once per deployment)

The product is the CRM. The Shopify app is only a connector: opening it
from Shopify sends the merchant to the CRM, where they sign in (or sign
up) and the store is attached to that CRM account.

1. **Apply migrations** `071` to `074` (Supabase SQL editor or
   `supabase db push`).
2. **Operator console.** Set `PLATFORM_ADMIN_EMAILS` to your own email
   and sign up with it (signup is open by default). A **Clients** item
   then appears in your sidebar (`/platform`): every workspace with its
   WhatsApp, Shopify and recovery status, plus:
   - **New client**: creates the workspace and owner and gives you a
     one-time link to send them for setting a password (expires in about
     an hour; make a new one with *Access link*).
   - **Public signup** switch: *open* lets anyone sign up on `/signup`;
     *invite only* limits signup to clients you create and team-invite
     links. The database enforces this, not just the page.
   - **Own Shopify app**: registers a custom-distribution app for one
     store (see *Going live*).

   Clients get a CRM login either way: they sign up on the website, or
   you create it for them.
3. **Schedule the cron.** It uses the same secret as automations:
   ```
   */5 * * * *  curl -fsS -H "x-cron-secret: $AUTOMATION_CRON_SECRET" https://crm.example.com/api/recovery/cron
   ```
4. **Create the Shopify app** in the Shopify Dev Dashboard, using
   `shopify/shopify.app.toml.example`:
   - App URL: `https://<your host>/api/shopify/install`, `embedded = false`
   - Redirect URL: `https://<your host>/api/shopify/callback`
   - Webhooks, including the three mandatory privacy topics.
   - Set `SHOPIFY_API_KEY` (client id), `SHOPIFY_API_SECRET` and
     `NEXT_PUBLIC_SITE_URL` on the server.

### Testing without Shopify approval

You don't need any review to build and test end to end:

1. Create the app in the Dev Dashboard but **don't pick a distribution
   method yet**.
2. Create a **development store** from the Dev Dashboard.
3. In the app: *Settings → Access requests → Protected customer data →
   Manage*. Select customer data plus name, email, phone and address, and
   save. On development stores the data is available as soon as you save,
   with no review. Without this step checkouts arrive with no phone
   number and are skipped.
4. Sign up on your CRM, open *Cart recovery → Connections*, enter the
   development store's domain and approve. Or install the app on the
   development store from the Dev Dashboard: Shopify opens
   `/api/shopify/install`, which asks you to sign in and then connects.
5. In the development store, enter a phone number at checkout and leave
   without paying. The checkout appears under *Cart recovery → Checkouts*.

### Going live

Real (non-development) stores need the **public** distribution and
Shopify's data-protection review for level 2 customer data (phone).
Shopify says the review can take a couple of weeks: submit early.

- **Unlisted** public app: merchants install it from a link you give
  them. **Listed** on the App Store: stricter requirements, which may
  include running embedded in Shopify admin and charging through
  Shopify's billing. Check Shopify's current App Store requirements
  before choosing listed.
- **Clients you need live before approval:** create a *custom
  distribution* app for that one store (no review, level 2 data granted
  immediately) and register its client id and secret under *Clients → Own Shopify app*. That shop then uses
  its own app; every other shop uses the public one.

## Merchant setup (per tenant)

1. **Get a CRM login**: sign up on the website or ask you for one.
2. **Settings → WhatsApp**: connect their own number (Phone Number ID,
   WABA ID, System User token).
3. **Settings → Templates**: create a *Marketing* template and wait for
   Meta's approval, e.g.

   > Hi {{1}}, you left {{2}} in your cart. Complete your order before it sells out!
   > [Button: Complete order → `https://their-store.myshopify.com/{{1}}`]

4. **Connect the store**: install the app from Shopify and sign in when
   asked, or enter `their-store.myshopify.com` under *Cart recovery →
   Connections*. Other platforms: create an API key with the
   `checkouts:write` scope and call the API below.
5. **Cart recovery → Sequence**: add up to 5 follow-ups (e.g. 1 hour,
   24 hours, 72 hours), map template values, and switch it on.

## Behaviour

| Rule | Detail |
| --- | --- |
| Delays | Measured from the moment the checkout was abandoned, not from the previous message. |
| Shopper still active | While nothing has been sent, every checkout update pushes the first message back. |
| Order placed | `orders/create` (matched by `checkout_token`) or a `completed_at` update stops the sequence at once. |
| Consent | On by default: only shoppers who accepted email/SMS marketing at checkout. Shopify has no WhatsApp-specific consent. |
| Opt-out | Tag a contact `opt-out` and they are never messaged again. |
| Phone format | E.164 (`+…`) is required, unless the merchant sets a default country code for numbers typed without `+`. The country is never guessed. |
| Late steps | A step more than 24h overdue (cron outage) is skipped, not sent. |
| Failed send | Logged on the checkout and in `checkout_recovery_attempts`; the sequence moves on rather than retrying a rejected template. |
| Switched off | Due checkouts are marked *Skipped: recovery was switched off*. |
| Revenue | "Recovered revenue" counts only orders placed **after** at least one WhatsApp message. |

Template variables: `{{first_name}}`, `{{customer_name}}`, `{{checkout_url}}`,
`{{checkout_path}}` (URL suffix for a dynamic button), `{{total}}`,
`{{currency}}`, `{{items}}`, `{{first_item}}`, `{{item_count}}`,
`{{store_name}}`. Add a fallback with `|`, e.g. `{{first_name|there}}`.

## Public API (non-Shopify stores)

```
POST /api/v1/checkouts                     scope: checkouts:write
{ "id": "cart_123", "phone": "+447700900123", "first_name": "Sam",
  "marketing_consent": true, "currency": "GBP", "total": 59.9,
  "items": [{ "title": "Tee", "quantity": 2, "price": 29.95 }],
  "checkout_url": "https://shop.example/cart/recover/abc",
  "abandoned_at": "2026-12-15T10:00:00Z" }

POST /api/v1/checkouts/{id}/complete       scope: checkouts:write
{ "order_id": "1042", "total": 59.9 }
```

The first call is idempotent on `id`, so send it again whenever the cart
changes. `checkout_url` must be https.

## Security model

- Shopify webhooks: HMAC-SHA256 over the raw body. A bad signature gets a 401.
  The tenant comes from the stored shop row, never from the payload.
- OAuth: Shopify query HMAC, a signed 10-minute `state` naming the CRM
  account, a browser-bound nonce cookie, and a shop-domain match are all
  required. Shop domains are restricted to `*.myshopify.com` before any
  outbound call. A shop already connected to another account is refused.
- Shopify access tokens are AES-256-GCM encrypted with `ENCRYPTION_KEY`, and
  the column is not readable by any dashboard user.
- Members read through RLS. Every write except settings (admin+) goes
  through server routes.

## Running the integration test

`src/lib/recovery/recovery.integration.test.ts` runs against a real
Postgres with all migrations applied, behind PostgREST (Meta is mocked).
It is skipped unless these are set:

```
RECOVERY_IT_URL=http://localhost:3000          # PostgREST base URL
RECOVERY_IT_SERVICE_JWT=<JWT with role service_role>
RECOVERY_IT_ACCOUNT_ID=<an accounts.id to use as the tenant>
```
