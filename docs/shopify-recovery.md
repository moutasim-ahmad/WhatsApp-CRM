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

1. **Apply migrations** `071_shopify_checkout_recovery.sql` and
   `072_redeem_invitation_recovery_tables.sql` (Supabase SQL editor or
   `supabase db push`).
2. **Schedule the cron.** It uses the same secret as automations:
   ```
   */5 * * * *  curl -fsS -H "x-cron-secret: $AUTOMATION_CRON_SECRET" https://crm.example.com/api/recovery/cron
   ```
3. **Create a Shopify app** (only needed for Shopify stores):
   - In the Shopify Dev Dashboard (or Partner dashboard) create an app.
     Distribution: **public, unlisted** (any merchant can install it from
     your link), or **custom** if you onboard a handful of stores yourself.
   - Set the redirect URL to `https://<your host>/api/shopify/callback`
     and the app URL to `https://<your host>/recovery`.
   - Declare the webhooks, including the three mandatory privacy topics.
     See `shopify/shopify.app.toml.example`.
   - **Request protected customer data access** (Level 2: name, email,
     phone) for the app. Shopify does **not** include phone numbers in
     checkout webhooks for public apps until this is approved. Without
     it, every checkout lands as *Skipped: no phone number*.
   - Set `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` and
     `NEXT_PUBLIC_SITE_URL` on the server.

## Merchant setup (per tenant)

1. **Settings → WhatsApp**: connect their own number (Phone Number ID,
   WABA ID, System User token).
2. **Settings → Templates**: create a *Marketing* template and wait for
   Meta's approval, e.g.

   > Hi {{1}}, you left {{2}} in your cart. Complete your order before it sells out!
   > [Button: Complete order → `https://their-store.myshopify.com/{{1}}`]

3. **Cart recovery → Connections**: enter `their-store.myshopify.com` and
   approve the install in Shopify. Other platforms: create an API key with
   the `checkouts:write` scope and call the API below.
4. **Cart recovery → Sequence**: add up to 5 follow-ups (e.g. 1 hour,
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
