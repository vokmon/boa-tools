# offline-sale

For promotion sales paid outside the site. Asks for the buyers' emails and the plan, then for each
member:

1. 💳 creates the plan as an offline order, marked **paid**, starting now
2. ➕ if you chose to double it: extends it to **2 × the plan + the Trial's length** (7 days)
3. 🛑 cancels their running **Trial** (active or pending), now

In that order, so a failure never leaves someone with nothing: if the sale fails nothing else
happens; if the extension fails the order stays (extend it by hand) and the Trial is kept.

| Plan | Doubled |
|---|---|
| Bot 1 Month | 2 months + 7 days |
| Bot 2 Month | 4 months + 7 days |
| Bot 3 Months | 6 months + 7 days |
| Bot 6 Months | 12 months + 7 days |
| Bot 12 Months | 24 months + 7 days |

The doubled end is Wix's own end for the plan + the plan's length again + 7 days. Bought 23/11:
Bot 1 Month ends 23/12, doubled 30/01.

```
bun run offline-sale
? Buyers' emails (paste them, one per line or comma separated; empty line to finish):
? Which plan did they buy?        ❯ Bot 1 Month  (1 month, 2990 THB) ...
? Double it? Bot 1 Month → 2 months + 7 days (y/N)
? Dry run first? (Y/n)
… the dry run …
? Sell Bot 1 Month (doubled) to these 2 members now? (y/N)
```

`--plan "Bot 1 Month"`, `--double` / `--no-double` and `--dry-run` / `--no-dry-run` skip their
question. The emails are always asked (without a terminal, read from stdin).

```
① Members (4 emails)
      👤  1. Name <email>: Trial ACTIVE, 22/11/2026 → 29/11/2026
      ⏭️   2. Name <email>: already has Bot 1 Month (ACTIVE, 22/11/2026 → 29/01/2027), skipped
      ❌  3. nobody@example.com: no member with this email, skipped
② Sell (dry run)
   👤 [1/2] Name <email>
      💭 💳 would sell Bot 1 Month, paid: 23/11/2026 → about 23/12/2026
      💭 ➕ would extend to about 30/01/2027 (2 months + 7 days)
      💭 🛑 would cancel Trial (ACTIVE, 22/11/2026 → 29/11/2026)
③ Summary
```

Skipped, and not touched:
- emails with no member, and members who are not approved
- members who already have an active, pending or paused paid plan (out of scope)

Emails can be separated by new lines, commas, spaces or semicolons; case and duplicates don't
matter, and anything that isn't an email is listed and ignored. The dry run's dates are "about":
Wix sets the exact end when it creates the order, and the live run shows it.
