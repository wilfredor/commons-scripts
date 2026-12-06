# Robocito

The code of [Robocito](https://commons.wikimedia.org/wiki/User:Robocito), the bot
account of [Wilfredor](https://commons.wikimedia.org/wiki/User:Wilfredor) on
Wikimedia Commons. It only edits the file pages of photos that Wilfredor took and
uploaded. The tasks, the rules and the test edits are on the bot's user page, and
the request for the bot flag is
[Commons:Bots/Requests/Robocito (2)](https://commons.wikimedia.org/wiki/Commons:Bots/Requests/Robocito_(2)).

## Files

- `robocito.py` runs a plan: it saves each edit as Robocito and checks it.
- `plan_test.py` builds the plan of the six test edits, which add the air
  temperature and the elevation. The plans of the other tasks are built the same way.
- `save_creds.py` saves the bot password from the clipboard into
  `~/commons-helper/.creds-robocito`, readable only by you, and empties the clipboard.
  Another file can be given in the `ROBOCITO_CREDS` environment variable.

Python 3.9 or later with `requests`. `save_creds.py` uses `pbpaste`, so it is macOS only.

## Running it

```
python3 robocito.py login                 # checks the login only
python3 robocito.py run PLAN.json --dry   # shows every change and saves nothing
python3 robocito.py run PLAN.json         # saves and verifies each edit
```

The bot password is made on Special:BotPasswords while logged in as Robocito,
not as the operator, so that the edits are made by the bot account.

## The plan

A JSON list. Each item has

- `pageid` and `title`;
- `baserevid`, the revision the plan was made from. If the page changed since,
  the item is skipped;
- `old_text` and `new_text`, the whole page before and after;
- `summary` and `minor`;
- optionally `category_edit: true`, which lets the edit remove category lines;
- optionally `allow_moves: true`, only for a repair whose diff was read by hand.

## What the bot checks by itself

- A plan that removes text is refused, except in the two cases above.
- One save every 10 seconds without the bot flag and every 5 seconds with it,
  with `maxlag=5`.
- Every edit uses `assertuser=Robocito` and `nocreate`, and `bot=1`, which only
  counts once the account has the flag.
- After each save the page is read again and compared with the plan.
- The run stops after a failed check, and at once when the account is blocked,
  logged out or loses a right, or when the wiki asks for a CAPTCHA.
- Each saved edit goes to `robocito_log.jsonl`, in the folder of the plan, with
  the old and the new revision, so that a run can be checked and undone.
