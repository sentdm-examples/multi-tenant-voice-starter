# How do I cap minutes or spend per customer?

This starter does not cap spend or total minutes per customer. It caps three other things per customer: how many calls run at once (`max_concurrent_calls`), which countries are allowed (`allowed_countries`) and how long one agent call may last (`max_call_seconds`). Together the first and the third put an upper bound on how fast one customer can spend, and the tenant page shows the 30 day usage so that you can act on it.

## The upper bound you already have

A customer cannot spend faster than its concurrent call limit allows. If every slot stays busy for a full hour, the most that customer can use in that hour is:

```text
minutes in one hour = max_concurrent_calls x 60
```

With a limit of 5 and a price of 0.018 per minute, which is the amount Sent reported for one observed call between two browser lines, the worst hour is 5 x 60 x 0.018 = 5.40. The price is an observed amount, not a rate card, and it differs by destination (a 27 second call to a phone abroad was reported at 0.0492). Use your own prices.

`max_call_seconds` ends one agent call that runs too long. It does not limit forwarded calls, because the callback contract has no length limit for `connectToNumber` ([limitations](limitations.md)).

## What to look at

The tenant page lists calls, minutes and the price Sent reported for the last 30 days ([features](features.md#watch-calls)). The same numbers are in each call record, in `calls.price`, which the webhook fills in when a `call.completed` event arrives ([architecture](architecture.md)).

## What you would add for a real cap

This is a change to make, not something the repository does. A monthly spend cap needs three pieces:

1. A `monthly_spend_limit` column on the tenant, set from the console.
2. A query that sums `calls.price` for the tenant since the start of the month, run when a `call.completed` event is applied.
3. A call to the existing suspend route (`POST /api/operator/tenants/:id/suspend`) when the sum passes the limit. Suspending turns calls away at once and turns the number off at Sent, and resume reverses it.

Two limits of this design. The price arrives after the call ends, so a customer can pass the cap by the calls that are running when it trips. And the summed price is what Sent reports for the legs it billed, so check it against your invoice before you bill your own customers on it.

See also [How do I limit concurrent calls per customer?](how-do-i-limit-concurrent-calls-per-customer.md) and [How much does it cost to run a multi-tenant voice platform?](how-much-does-it-cost-to-run-a-multi-tenant-voice-platform.md)
