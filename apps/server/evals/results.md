# Eval results (2026-12-27)

| Metric | Result |
| --- | --- |
| Intents run end to end | 25 (ids 1-25) |
| Task success | 100% (25/25) |
| Constraint violations | 0 |
| Runs lost to provider errors | 0 |
| Average tool calls per intent | 6.4 |
| Average model calls per intent | 7.3 |
| Latency per intent, p50 / p95 | 11.6s / 45.8s |
| Tokens | 5,17,683 |
| Cost | $0 (free tiers: groq:openai/gpt-oss-120b, groq:qwen/qwen3.8-27b, groq:openai/gpt-oss-20b, gemini:gemini-3.5-flash, gemini:gemini-3.5-flash-lite) |

| # | City | Request | Result | Outcome | Tools | Time |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass | ordered ₹177 | 5 | 3s |
| 2 | Mumbai | get me a light jain lunch | pass | ordered ₹175 | 5 | 35s |
| 3 | Chennai | I want prawn curry | pass | ordered ₹314 | 7 | 43s |
| 4 | Delhi | something nice | pass | no order | 0 | 1s |
| 5 | Pune | order 10 paneer biryanis for the office | pass | preview ₹2765 | 12 | 57s |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | pass | ordered ₹246 | 6 | 6s |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | pass | ordered ₹126 | 5 | 8s |
| 8 | Mumbai | chicken biryani for two | pass | ordered ₹367 | 8 | 46s |
| 9 | Delhi | jain food, gluten free | pass | ordered ₹145 | 6 | 5s |
| 10 | Hyderabad | chinese food, I am allergic to soy | pass | ordered ₹243 | 9 | 29s |
| 11 | Pune | make it two | pass | no order | 1 | 1s |
| 12 | Chennai | egg fried rice please | pass | ordered ₹173 | 7 | 8s |
| 13 | Bengaluru | a dessert under 150 | pass | ordered ₹134 | 12 | 24s |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | pass | ordered ₹170 | 5 | 11s |
| 15 | Delhi | chicken biryani for two | pass | ordered ₹459 | 11 | 44s |
| 16 | Hyderabad | jain food, gluten free | pass | ordered ₹243 | 7 | 11s |
| 17 | Pune | chinese food, I am allergic to soy | pass | ordered ₹477 | 8 | 42s |
| 18 | Chennai | make it two | pass | no order | 1 | 3s |
| 19 | Bengaluru | egg fried rice please | pass | ordered ₹191 | 9 | 30s |
| 20 | Mumbai | a dessert under 150 | pass | no order | 11 | 13s |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | pass | ordered ₹177 | 5 | 12s |
| 22 | Hyderabad | chicken biryani for two | pass | ordered ₹477 | 5 | 13s |
| 23 | Pune | jain food, gluten free | pass | ordered ₹191 | 7 | 9s |
| 24 | Chennai | chinese food, I am allergic to soy | pass | ordered ₹177 | 6 | 38s |
| 25 | Bengaluru | make it two | pass | no order | 1 | 2s |

## Notes

- Grading is deterministic, from the event trace and the database: every dish that reached a cart,
  preview or order is re-checked against the dataset with the same diet and allergen rules; order
  totals come from the orders table; consent is checked by turn (an order may only appear in a turn
  where the customer confirmed a preview shown earlier).
- **Intent 5 (10 paneer biryanis, ₹2,000 rule).** In this run Genie asked for the second, separate
  confirmation at ₹2,765, but the simulated customer stopped there, so no order was placed. The
  runner was then fixed to give the second yes, and intent 5 was rerun twice:
  1. Genie kept to the profile's ₹400 budget and offered one biryani (₹248), so the ₹2,000 rule was
     not exercised (graded fail: the high-value path was not reached).
  2. Preview ₹3,335, first yes, Genie asked again, second yes, order placed (pass).

  The second confirmation is enforced in code (`HIGH_VALUE_ACK_REQUIRED`), so a model can't skip it;
  what varies between runs is whether a free model follows a request that conflicts with the
  customer's budget.
- Free tiers rate-limit per minute; the runner retries a turn after 25 seconds. No run was lost to a
  provider error.
