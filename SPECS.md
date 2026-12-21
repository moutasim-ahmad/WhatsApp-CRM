# Product spec: WhatsApp CRM for Shopify merchants

Single source of truth for what the product does, what is built, and what
is next. Update it in the same commit as the feature.

**Status:** ✅ built and tested · 🧪 built, not yet tried with real
Shopify/Meta accounts · 🔜 next · 💡 proposed, not decided

## 1. Product in one paragraph

A multi-tenant WhatsApp CRM. Each client (a workspace) connects **its
own** WhatsApp Business account, so Meta bills the client directly, and
optionally its own Shopify store. The core is the CRM: shared inbox,
contacts, campaigns, automations. Shopify is a connector that feeds
abandoned checkouts and orders into it. The operator (us) can create
client workspaces and see every client's health from one console.

## 2. Decisions made

| Decision | Choice | Date |
|---|---|---|
| Base code | Fork of wacrm v0.8.0 (MIT) | 2026-12 |
| Who gets an account | Self-signup on the website (open by default) **or** created by the operator. Switchable to invite-only. | 2026-12-18 |
| Shopify distribution | One **public** app; merchants install it from Shopify and sign in to the CRM to connect. Start **unlisted**. Per-store custom apps as a bridge before approval. | 2026-12-18 |
| Shopify app UI | Not embedded in Shopify admin; the product is the CRM | 2026-12-18 |
| WhatsApp billing | Each client's own WABA and token; Meta bills them | 2026-12 |
| Our billing (subscriptions) | Deferred | 2026-12-18 |
| Branding | Deferred. "WhatsApp" can't be in the product name (Meta brand rules). Working proposal: **Cartback**. | 2026-12-18 |

## 3. Features

### 3.1 CRM core (from wacrm)

- ✅ Shared inbox on the official WhatsApp Business API: assignment, status, notes, real-time
- ✅ Contacts, tags, custom fields, CSV import, deduplication
- ✅ Sales pipelines (Kanban) with deals linked to conversations
- ✅ Broadcasts (marketing campaigns) with approved templates, per-recipient variables, delivery/read tracking
- ✅ No-code automations and visual flows: keyword/new-contact/schedule triggers, waits, branches, tags, webhooks
- ✅ AI reply assistant (client's own OpenAI/Anthropic key), auto-reply bot, knowledge base
- ✅ Dashboard: response times, volume, pipeline value, activity feed
- ✅ Team accounts: invite links, roles owner/admin/agent/viewer, ownership transfer
- ✅ Public REST API (`/api/v1`) with scoped API keys; MCP server
- ✅ 4 languages: en, es, pt, ko

### 3.2 Abandoned-checkout recovery (added)

- 🧪 Shopify connection: OAuth (HMAC, signed state, nonce cookie), encrypted token, webhook registration, one shop per workspace
- 🧪 Webhooks: `checkouts/create|update`, `orders/create` (marks recovered), `app/uninstalled`, privacy `customers/redact` and `shop/redact`
- ✅ Up to 5 timed WhatsApp template follow-ups per workspace (15 min to 30 days apart)
- ✅ Template variables: first name, cart link, total, items, store name, with fallbacks; header and URL/coupon button parameters
- ✅ Skip rules: no phone, invalid phone, no marketing consent (on by default), below minimum cart value, contact tagged `opt-out`
- ✅ Stops automatically when the order is placed; race-safe against a send in flight
- ✅ Cron runner with row leases (safe to run on several servers)
- ✅ Dashboard: abandoned, messaged, recovered after a message, recovered revenue, checkout list with filters
- ✅ `POST /api/v1/checkouts` and `/complete` for WooCommerce and custom stores

### 3.3 Accounts, operator and Shopify app flow (added)

- ✅ Signup modes: `open` / `invite_only`, enforced by a database trigger (not just the page); team invites and operator-created clients work in both
- ✅ Installing from Shopify leads to CRM login/signup, then back to finish connecting the store
- ✅ Operator console `/platform` (emails in `PLATFORM_ADMIN_EMAILS`): all workspaces with owner, last sign-in, WhatsApp/Shopify/recovery status, 30-day recovered value
- ✅ Create a client plus a one-time set-password link; new link on demand
- ✅ Public-signup switch in the console
- ✅ Per-store custom Shopify app credentials (encrypted), used instead of the public app for that store

## 4. Not yet verified

- 🧪 End to end on a real Shopify development store (OAuth, webhooks, phone numbers with protected-data access)
- 🧪 Real WhatsApp template sends with header/button parameters
- 🧪 Real Supabase Auth: invite-only trigger under GoTrue, operator create-user and access link
- 🧪 Shopify field names: `webhookSubscriptionCreate` `uri` input and API version `2026-10`

## 5. To be developed

### Must do before Shopify app review

1. 🔜 **Customer data request**: let the merchant export a customer's recovery data. The `customers/data_request` webhook only acknowledges today, and its code comment claims an export that doesn't exist.
2. 🔜 Privacy policy and data-protection answers for Shopify's protected customer data review
3. 🔜 Rebrand: product name, app title, README (still wacrm's, with Hostinger referral links)

### Next

4. 💡 Sync Shopify customers and orders into Contacts, so campaigns can target buyers (e.g. "ordered in the last 90 days")
5. 💡 Order notifications over WhatsApp: order confirmed, shipped, delivered
6. 💡 Auto-generated Shopify discount code per recovery message (the template button can already carry a code)
7. 💡 Operator: open a client's workspace as support (impersonation with an audit log). Today one login = one workspace, so agency staff need a separate login per client.
8. 💡 After login, return to the page that was requested (protected pages currently drop the destination)
9. 💡 Recovery: per-step stats, A/B test two templates

### Later / deferred

10. 💡 Subscription billing for workspaces
11. 💡 Listing in the Shopify App Store: may require an embedded app and Shopify Billing; decide after the unlisted app proves out

## 6. Operations checklist (not code)

- Make the GitHub repo private; rename the default branch to `main`
- Supabase project, migrations 001 to 074, custom SMTP for auth emails
- Hosting with HTTPS and env vars (see `.env.example`), cron every 5 min for `/api/recovery/cron`
- Shopify Dev Dashboard app plus development store for testing (see `docs/shopify-recovery.md`)
- Submit the app for protected customer data review early (Shopify: can take a couple of weeks)

## 7. Where things live

- Setup and behaviour of recovery: `docs/shopify-recovery.md`
- Public API: `docs/public-api.md`
- Database: `supabase/migrations/` (071 to 074 are ours)
- Recovery code: `src/lib/recovery/`, Shopify: `src/lib/shopify/`, operator: `src/lib/platform/`
