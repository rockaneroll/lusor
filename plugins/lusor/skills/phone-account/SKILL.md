---
name: phone-account
description: Use when checking Lusor account entitlements, plan limits, credit or phone-minute allowances, extra credit packs, bonus credits, Ambassadors, Affiliates, OAuth versus API-key tool availability, keyless limits, or billing boundaries before starting a cloud phone or reporting an account issue.
---

# Phone account, entitlements, and limits

Use this skill to inspect workspace entitlements, enforce billing and platform boundaries, and hand off account or plan changes safely. It works on its own without other Lusor skills.

## Check advertised tools first

- Call `lusor_capabilities` or `lusor_account_entitlements` only if advertised in this session, after inspecting their advertised schemas. Never invent arguments.
- **No-tool or denied handoff:** If `lusor_account_entitlements` is absent or denied, do not guess balances or allowances. Share only verified status already returned by session tools (without raw errors or sensitive fields) and direct the user to Billing and Plans in [app.lusor.ai](https://app.lusor.ai). If no Lusor MCP tools are connected, tell the user to connect and sign in to the Lusor MCP server in their client or open [app.lusor.ai](https://app.lusor.ai).

## Connection tool tiers (informational)

Distinguish session coverage accurately without promising unavailable tools:

- **OAuth default (19 tools):** Covers app data, agent tasks, phone setup and diagnostics, direct controls, and issue reporting. Cloud-phone management and Code Mode tools are refused on OAuth.
- **API-key default (26 tools):** Exposes those 19 tools plus 5 cloud-phone management tools (`lusor_add_phone`, `lusor_remove_phone`, `lusor_wipe_phone`, `lusor_install_app`, `lusor_list_app_installs`) and 2 Code Mode tools (`lusor_api_ref`, `lusor_api_call`).
- **Keyless OAuth (when active on the server):** Only 7 own-phone Android tools run without signing in (`lusor_connect_phone`, `lusor_list_phones`, `lusor_get_phone`, `lusor_check_connection`, `lusor_screenshot`, `lusor_screen_state`, `lusor_phone_action`), up to 50 changing actions per day per phone. Keyless iPhone pairing and the other 12 OAuth tools return a sign-in and claim link.

## iPhone and cloud-start boundaries

1. **Existing iPhone access only.** Paired personal iPhones and existing Cloud iPhones operate only under existing terms. Never offer, attempt, or fall back to a timed iPhone start, timed iPhone pricing, or a purchase fallback.
2. **Entitled timed Cloud Android only (when `lusor_start_phone` is advertised).**
   - Check entitlement and limits first (`lusor_account_entitlements` if advertised) and inspect `lusor_start_phone`'s advertised schema for its preview and confirmation fields.
   - Show the user the exact preview, device type, and allowance or limit impact, and wait for explicit confirmation before starting.
3. **No commerce through chat or APIs.** Never initiate checkouts, phone purchases, subscriptions, plan changes, silent upgrades, overages, or auto top-ups through any tool or API call.
4. **Stop on blocked entitlement with no substitute.** If an entitlement is missing, exhausted, denied, or unsupported (including when `lusor_start_phone` is absent or lacks required preview fields), stop and direct the user to [app.lusor.ai](https://app.lusor.ai). Never fall back to a purchase tool, never silently switch phones, and never substitute an agent or user action on a phone to bypass a blocked entitlement.

## Extra credits, Ambassadors, and Affiliates

Keep these five live options separate and never promise approval, credits, or payouts:

- **Paid one-time credit packs:** Workspace admins can buy 2,500, 10,000, 50,000, 100,000, or 500,000 non-expiring credits in Billing at [app.lusor.ai](https://app.lusor.ai) ([docs.lusor.ai/help/plans-and-credits](https://docs.lusor.ai/help/plans-and-credits)). Rates run from $2.00 per 1,000 credits on Free ($5.00 for the 2,500-credit entry pack) down to $1.25 per 1,000 credits on Scale and Business, and packs spend after monthly included credits. Agents never initiate checkouts or purchases.
- **Optional onboarding bonus credits:** The live 5-task Social Credit Pack under Getting Started in [app.lusor.ai](https://app.lusor.ai) offers up to 650 total credits across five strictly opt-in tasks, including up to 325 instant credits (not 650 plus 325): GitHub star (250 verified, 125 instant), X follow (100 verified, 50 instant), LinkedIn follow (100 verified, 50 instant), LinkedIn like on Lusor's pinned post separately from following the page (100 verified, 50 instant), and YouTube subscribe (100 verified, 50 instant). Prior claims reduce what remains. At zero balance, eligible instant claims come first because phone verification requires a positive balance. Every task is strictly opt-in and never runs automatically on setup. Mention only live bonuses and never promise unreleased bonus tasks or credits.
- **App Skill contributor bounty (separate from onboarding):** [CONTRIBUTING.md](https://github.com/lusor-ai/skills/blob/main/CONTRIBUTING.md#credit-bounty) awards 2,500 credits for a qualifying new App Skill (or 500 credits for a substantive flow or reference update) only once verified on a real phone and promoted into the main verified catalog (`skills/`), after maintainer review; merges into `skills-unverified/` do not earn credits.
- **Ambassadors (approved monthly creator credits):** Founding 50 Lusor Builders ([lusor.ai/ambassadors](https://lusor.ai/ambassadors), [docs.lusor.ai/ambassadors-and-affiliates](https://docs.lusor.ai/ambassadors-and-affiliates)) publish one public demo, tutorial, repo, or app skill every 30 days. Tiers are Ambassador (25,000 monthly credits), Lead (50,000 monthly credits, eligible after 3 active months), and Fellow (100,000 monthly credits, invitation only), with no fixed pay or cash bonus for reach. Users apply via support@lusor.ai.
- **Affiliates (cash referral commission):** Referrers at [lusor.ai/affiliates](https://lusor.ai/affiliates) earn a 15% recurring cash commission on referred paid customer payments for 12 months through Dub Partners. Paid customers only, with no self-referrals or trademark search ads; Ambassadors can also participate.

## Account support and output safety

- For billing settings, upgrades, payment methods, invoices, or workspace membership, direct the user to [app.lusor.ai](https://app.lusor.ai).
- If the user asks to file an account, plan, or billing issue and `lusor_report_issue` is advertised, call it with `kind: "account"` without `confirm_draft` first, show the exact draft text, and send with `confirm_draft` only after approval. If `lusor_report_issue` is absent or denied, direct the user to [app.lusor.ai](https://app.lusor.ai).
- Never promise refunds, credits, or pricing exceptions, and never include unredacted sensitive fields, tokens, screenshots, signed or private media URLs, or raw error dumps in chat or issue drafts.
