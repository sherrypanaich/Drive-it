# Drive it

**A mileage log that keeps itself, what a day of driving really paid, and the year's numbers for tax time.** For people who deliver with their own car in Canada (built around Instacart in Ontario). It runs on a computer you own: no account with anyone, no subscription, and your records never leave home.

Drive it is part of the **Budget it** family, next to [Split it](https://github.com/sherrypanaich/split-it) (shared bills), [Budget it](https://github.com/sherrypanaich/Budget-it) (your money) and [Home it](https://github.com/sherrypanaich/Home-it) (your day).

## What it does

- **Built to save tax.** Home shows what your write-offs have saved this year and what would save more, each with its worth in dollars. A monthly bill is one tap.
- **No shift to start.** Your phone logs every drive; your batches say when you worked. Drives to the first store, during and between batches, and home again count as business by themselves.
- **The odometer from the car.** With Home it linked, the reading comes from the car itself (Hyundai Bluelink) at the start and end of each drive. Or type it.
- **Every drive, logged by your phone.** An iPhone Shortcut on the car's Bluetooth logs each drive with its times and odometer. Drives with only a short stop between them show as one trip; tap Business or Personal, and join or split trips yourself.
- **Pay and car costs from the bank.** With Budget it linked, the deposits from Instacart, Uber Eats, DoorDash and the other apps you name come in by themselves, and so do gas fill-ups. Insurance, parking, tolls, repairs and your phone plan wait for one tap: Work or Not work. Or add pay in one sum each week.
- **Batches.** Store, pay, tip, km and minutes, from the app's pay details.
- **Is it worth it?** An offer’s real pay per hour after gas and wear, before you accept it. Double-tap the back of your iPhone on an offer in Instacart, Uber Eats, DoorDash or any app and it says take it, maybe or skip it.
- **Real pay.** Every day and week after what the km cost you. Gas per km is learned from your own fill-ups.
- **The CRA logbook.** Date, destination, reason and km for every business trip, the odometer at the start and end of the year, and CSV files for an accountant.
- **Car costs with receipts.** Gas, insurance, maintenance, tires, interest or lease, parking, phone and more, each with an optional photo.
- **Taxes.** The year laid out for form T2125: income, expense lines by business-use %, depreciation (CCA), an estimate of CPP, and how much to set aside.
- **GST/HST watch.** Pay over four quarters against the $30,000 small-supplier line.
- **Minimum pay check.** Batches that paid under Ontario's minimum wage for their minutes, tips not counted.
- **Car care by km.** Oil, tires, cabin filter and brakes, counted from the odometer.
- **When it pays.** Your real pay per hour by day and hour, and by store.
- **Assistants (MCP).** Connect Claude or another assistant to log batches and ask about your week. Nothing inside Drive it uses AI.

The numbers are estimates that follow the published rules. They are not tax advice.

## Install

You need Linux, macOS or Windows with [Node.js](https://nodejs.org) 22 or newer. There are no packages to install.

```
git clone https://github.com/sherrypanaich/Drive-it.git drive-it
cd drive-it
node server.js add-user YOURNAME
node server.js
```

Open <http://localhost:8110> and sign in. The first person added is the owner.

**As a service on Linux** (starts on boot, safe to run again to update):

```
bash install.sh
```

**With Docker:**

```
docker compose up -d
docker compose exec drive-it node server.js add-user YOURNAME
```

## Settings

Copy `drive-it.env.example` to `drive-it.env`, fill in what you use, and restart. Every line is explained in the file. The ones most people set:

| Setting | What it does |
| --- | --- |
| `TZ` | Your time zone, so drives and "today" follow your clock. |
| `PUBLIC_URL` | The address you open it at, for email links and assistants. |
| `HOME_IT_URL` | Home it's address, to read the car's odometer through it. |
| `BACKUP_COPY_DIR`, `BACKUP_PASSPHRASE` | A second, locked copy of your records off the laptop. |

## Reach it from your phone

Drive it is most useful on your phone, in the car. Put the laptop behind something that gives it a private or https address, such as [Tailscale](https://tailscale.com) or a Cloudflare tunnel, set `PUBLIC_URL` to that address, then open it on your phone and add it to your home screen. Long-press the icon for Is it worth it?, Add batch and Add gas.

**Check offers with a double tap (iPhone).** iPhones don't let one app read another's screen, so Drive it uses a Shortcut: Take Screenshot, Extract Text from Image (done on the phone), then Get Contents of URL sends only the words to your private offer address, and Show Notification or Speak Text gives the answer. Put the Shortcut on Settings, Accessibility, Touch, Back Tap. Make the address in Drive it, Settings, Offers from your iPhone; the steps are shown there. The address answers in plain text, one sentence, and keeps the check in your list for the day.

## The odometer from the car

Home it already holds the Hyundai Bluelink sign-in, so Drive it asks Home it and never sees your password.

1. Set `HOME_IT_URL` in `drive-it.env`.
2. In Home it's folder, make a key: `node server.js mcp-key YOURNAME`.
3. In Drive it's folder: `APP_URL=http://localhost:8100 node server.js link-home YOURNAME`, and paste the key when it asks. (`APP_KEY=the-key` in front works too.)

Or run Home it's `all-apps/apps link YOURNAME`, which does it for every app. When the car doesn’t answer, the drive is still logged, and the year’s total comes from the next reading.

## Pay from the bank, through Budget it

Budget it already sees your bank, so Drive it asks it for money in whose name has one of your apps (Settings, Apps you drive for; Instacart deposits say Maplebear). It checks every 6 hours, and each deposit is added once. It also looks at Budget it's Transport, Home & bills and Shopping charges for car costs (drive.js costMatch): a gas station over $15 is added; the rest wait for a tap.

1. In Budget it's folder, make a key: `node server.js mcp-key YOURNAME`.
2. In Drive it's folder: `APP_URL=http://localhost:8090 node server.js link-budget YOURNAME`, and paste the key when it asks. (`APP_KEY=the-key` in front works too.)

Or run Home it's `all-apps/apps link YOURNAME`, which does both links.

## Log every drive from your iPhone

Settings, Drives from your iPhone makes two private addresses. In the Shortcuts app, make two Bluetooth automations for your car (Is Connected and Is Disconnected, Run Immediately), each with a **Get Contents of URL** action set to POST and one of the addresses. The phone must reach Drive it from the car, so use your public address. On Android, an automation app that can call a web address does the same.

## How business km are counted

- **On a batch** (store to customers): business.
- **Between batches** (online, waiting or moving to a better spot): business. A switch in Settings turns this off.
- **Getting to the first store and home again:** business. You have no office or depot, so home is your main place of business, and the CRA counts driving from it for the work (its own example is a fisher driving from home to the boat). The logbook keeps these km on their own line, and a switch in Settings leaves them out if you ever work from somewhere else.
- **Other business trips** (buying bags, a visit to a site): logged with where and why.

The business-use % is business km divided by all km the car drove in the year, from the odometer. Costs shared with personal driving count by that %.

## Connect an assistant

Settings, AI assistants shows the address to give your assistant (`https://your-address/mcp`). It opens a Drive it sign-in to approve. For an assistant that needs a key instead: `node server.js mcp-key YOURNAME`.

Tools: `drive_status`, `log_batch`, `add_pay`, `drives_to_sort`, `sort_drive`, `join_drives`, `check_batch`, `add_cost`, `add_trip`, `week_summary`, `year_summary`, `mileage_log`, `car_care`, `what_needs_me`, `get_from_budget_it`, `found_in_bank`, `mark_found`, `tax_dates`, `best_times`, `set_week_goal`, `ready_check`, `my_points`.

In an assistant that shows MCP Apps (Claude does), `drive_status` and `week_summary` come with a small card: the week, the weekly goal, the tax saved, and the drives to sort with a Business and a Personal button.

## Tax dates and the tax pot

Drive it reminds you two weeks and two days before each tax date for the self-employed: the balance owing on April 30, the return on June 15, GST/HST dates once you register, and the four instalment dates (March 15, June 15, September 15, December 15) when the tax you owe is over $3,000 this year and was in one of the two years before. Dates are from canada.ca; one on a weekend moves to the Monday.

Pay counts in the year it was earned, as the CRA asks of most self-employed income: a weekly deposit pays the week before it lands, so a January deposit for the last week of December is shared over the days you drove. Settings can switch this to the year the pay reached the bank.

With Budget it linked, each finished week's set-aside (income tax and CPP) goes to Budget it's `tax_pot`, which keeps a "Tax for driving" goal and holds that money back from safe to spend. Taxes, For your accountant, has the tax-time pack: one zip with the T2125 lines and Chart A, the logbook, costs, pay, batches and every receipt photo.

## Backups

The owner can download a backup file from Settings, and `node server.js backup FILE.zip` does the same on the laptop. `node server.js restore FILE` brings one back. Keep the logbook, the costs and the receipts for six years.

## Laptop commands

```
node server.js add-user NAME        node server.js list-users
node server.js set-password NAME    node server.js remove-user NAME
node server.js backup FILE.zip      node server.js restore FILE
node server.js mcp-key NAME         node server.js mcp-revoke NAME
node server.js link-home NAME       node server.js unlink-home NAME
node server.js link-budget NAME     node server.js unlink-budget NAME
```

## Development

`node --test test/*.test.js` runs the tests. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## License

MIT
