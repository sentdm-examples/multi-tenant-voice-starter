# How much does it cost to run a multi-tenant voice platform?

For this starter the hosting is about 13 US dollars a month on Render, at Render's prices of 2026-12-16. That figure is set by the plan you pick, and this repository did not measure how many customers one plan carries. What grows with each customer is Sent's charge for the customer's phone number and for the minutes its callers use. Sent's pages read for this repository do not state a number price, so the monthly total for 50 customers is not something this repository can give. The formula and the figures that were observed are below.

## The formula

```text
monthly cost = hosting
             + customers x price of one number a month
             + minutes of calls x price of a minute
             + the cost of the voice agent program, if you connect one
```

Hosting is fixed, the number price is the same for every customer, and minutes depend on how busy each customer is. A per customer concurrent call limit does not lower the price of a minute, but it caps how many minutes a customer can use at once.

## What is known, and what is not

| Part | Figure | Where it comes from |
| --- | --- | --- |
| Web service on Render | 7 US dollars a month for the `0.5c-512mb` plan | Render's pricing page, read on 2026-12-16 |
| Postgres on Render | 6 US dollars a month for the `0.1c-256mb` plan, plus 0.30 per GB a month of storage | Render's pricing page, read on 2026-12-16 |
| Hosting on Vercel with Neon | Depends on your Vercel and Neon plans | Prices are on the Vercel and Neon sites |
| Hosting in Docker on your own machine | Whatever the machine costs. SQLite works for one instance | Not a figure from this repository |
| A phone number at Sent | Unknown. No Sent page read for this repository states a price | [Limitations](limitations.md) |
| A minute of a call at Sent | Observed, not published: 0.018 for a one minute call between two browser lines, 0.0492 for a 27 second call from the browser to a phone abroad | [Calling from the browser](browser-calling.md), 2026-12-16 and 2026-12-20 |
| A voice agent program | Has its own model and speech costs. This repository contains none | [Manual test plan](manual-test-plan.md#risks-and-costs) |

A call of a few seconds was billed one minute in the calls that were observed, and the observed amounts are what Sent reported for a few test calls, in the currency Sent returned (USD). They are not a rate card. Read Sent's own pricing before you plan on them.

## What the starter does to help you watch cost

- The tenant page shows 30 days of usage per customer: calls, completed calls, calls turned away at a limit, minutes and the price Sent reported ([features](features.md#watch-calls)).
- `max_call_seconds` on each tenant is written to the agent, and Sent ends a longer agent call.
- It has no per customer spend limit. See [How do I cap minutes or spend per customer?](how-do-i-cap-minutes-or-spend-per-customer.md) for what to add.

## Check before you plan on a number

1. Turn on Auto Charge in your Sent account. Without it, every request for a new number answers `403 BUSINESS_034`.
2. Create one test tenant and read your balance before and after. The change is the price of one number as your account sees it.
3. Place a few calls of known length and read the price on the tenant page. Multiply by your expected minutes.
4. Price the render plan again on [Render's pricing page](https://render.com/pricing), because the figures above are dated.
