# What's new in Drive it

## v2.0.0 · January 2, 2027

**The copper and ice look, with buttons that fit their words.**

### New
- **Every page and pop-up in the new look.** The same one as in Budget it, Split it and Home it: flat cards with their heading inside, bars, thin line icons and one font. Copper is your money and work km, ice is tax, green is good and red only means trouble. Day and night, and the sign-in, invite, offline and assistant pages too.
- **Home starts with the tax you saved,** your km this week and the last 11 weeks as bars: work, personal and still to sort.
- **The tax pot on Home.** How much of this year's tax is already in Budget it, and how much more covers it.
- **What you keep of each dollar.** One bar for your year: yours, tax, gas and other costs.
- **Is this offer worth it, on Home.** Move pay, distance and time, and the answer changes as you go.
- **Hide amounts.** The eye at the top turns every amount into dots. Boxes you type in and an offer you're weighing stay readable.

### Improved
- **Small buttons.** No button runs from edge to edge any more, and the words in them are bigger. Each still has a full-size tap area.
- **On a laptop** the tabs are in the top line, in place of the side bar, and every page with enough on it is two columns.
- Buttons and tags say Work in place of Business, to match "Work or personal?".
- The write-offs page shows each kind of cost as a bar: what you paid and what counts.
- The font comes from your own laptop. Nothing is asked from Google Fonts.

### Fixed
- **An empty amount is missing, not $0.** Saving a cost with the amount left empty stored it as $0. Now it asks for the amount.
- "End it" on a shift left running opens the shift, so you can set when it ended. It did nothing before.
- Date and time boxes no longer squeeze each other on a narrow phone.

## v1.5.0 · January 2, 2027

**Ready for January, tax dates, and a pot for the tax.**

### New
- **Ready for driving.** A short list on Home until it's done: the car's value and how it's paid for, the day you start, one drive logged by the Bluetooth shortcut, one odometer reading from the car, the offer check tried once, and telling your insurer you deliver. Each ticks itself when Drive it sees it. A reminder comes on Dec 20 if anything is left.
- **Tax dates.** The balance owing (April 30), the return (June 15), GST/HST dates once registered, and the four instalment dates when the CRA is likely to ask for them, with Drive it's estimate for each. On Taxes, on Home three weeks before, and as reminders two weeks and two days before.
- **Best times.** "Saturday mornings pay $31 an hour, Tuesday evenings $17": your real pay per hour after gas and wear by day and part of the day, and what each app paid this year.
- **Weekly goal.** Set what you want each week after gas and wear in Settings. A bar on Home, and how many more hours at your usual rate.
- **Tax-time pack.** One zip for you or an accountant: the T2125 lines and Chart A, the logbook, costs, pay, batches and every receipt photo.
- **GST/HST helper.** Once registered: the HST in your pay, what you can claim back, and what you'd send under the regular and the quick method.
- **Tax pot in Budget it.** Each week's set-aside goes to a "Tax for driving" goal in Budget it, which holds it back from safe to spend. Needs Budget it v1.14.0.
- **Points and streaks.** Points for trips sorted the same day, receipt photos and weeks at your goal; streaks for weeks with nothing left to sort and weeks at your goal. Plain numbers, a switch in Settings, and Home it shows them too.
- **A card in Claude.** Asking Claude how the week went shows a small card with the week, your goal, the tax saved and the drives to sort, with a Business and a Personal button.
- New assistant tools: `tax_dates`, `best_times`, `set_week_goal`, `ready_check`, `my_points`.

### Improved
- **Pay counts in the year it was earned.** A deposit pays for the week before it lands, so the one for the last week of December, paid in January, now counts for December's year, shared by the days you drove. This is how the CRA counts most self-employed income. Settings can switch back to the year the pay reached the bank.

### Fixed
- **Drives that overlap count once.** Two drives logged for the same time (a shortcut that ran twice) added their km together. Each run of overlapping drives now counts once, from the odometer when it has readings.
- **Last year's job pay goes to last year.** From January to June, Settings asks which year the job pay is for. Typed then, last year's T4 was saved as this year's pay.
- **A January deposit for a January batch.** A deposit that paid for a batch on its own day now counts that day too, so early-January pay isn't all put in December while the batch it paid for is left out of January.

## v1.4.0 · December 11, 2026

**Two columns on your laptop.**

### Improved
- **A small laptop gets the two-column page.** A 14-inch laptop shows a page 960 wide, and Drive it there was one stretched column, with each amount far from its name. From 880 wide every page is two columns: the tax saved and found charges beside the drives to sort, your taxes beside your expenses.
- A found charge keeps its compact row (name and amount on top, Not work / Work beside the details) at that width too.

## v1.3.2 · December 11, 2026

**Your assistant hears the whole answer.**

### Fixed
- **Answers with numbers carry their sentence too.** Some assistants, Claude among them, read only the numbers of an answer when it has numbers, and never saw the sentence that came with them (what a week earned after gas, what to set aside, what to confirm first). Every answer with numbers now puts its sentence first in the numbers as well.
- **A refund is not pay.** When Drive it looks in Budget it for your gig deposits, it now counts only money filed as Income or Transfer, from the day you started driving on. Money back for an order you placed yourself (filed under Groceries or Takeout) and deposits from before you started no longer show up as pay to confirm.

## v1.3.1 · December 11, 2026

**Tax numbers you can count on.** Tips stay tips, the weekly set-aside counts CPP, and every km is counted once.

### Fixed
- **Tips no longer count as GST/HST sales.** Once the weekly Instacart deposits came in from Budget it, the year's tips dropped to $0 and the GST/HST watch could warn about $30,000 too early. A deposit now keeps the tips of the batches it paid.
- **The weekly "set aside for tax" includes CPP.** Each week asked for the income tax part only, while the year asks for CPP too, so you would have come up short at tax time.
- **An odometer reading typed at a fill-up counts for the year.** Without Home it linked, readings typed with fill-ups were ignored, so the year showed 0 km and no business use.
- **Drives during a shift count once.** A drive the phone logged during a shift was counted with the shift and again on its own, doubling business km.
- **A batch an assistant logs by day lands on that day.** Given only the day, it went on the evening before, sometimes in the week before.
- **A drive sorted with where and why counts in its week.** Marked business with where you went and why, it left the week: its km, gas and wear went to $0, while the same drive tapped plain Business counted. Logbook trips now count in their week as they do in the year.
- **A week's pay per hour matches its days.** Three 50-minute evenings at $27.71 an hour each made a week at $27.82 an hour, because each evening's hours were rounded first. The hours are now rounded once.
- **In January, the year and the logbook point at last year.** Once the deposit for the last week of December came in, "the year for taxes" answered with that one deposit, and the logbook said "No odometer readings this year yet", with no word of last year. Asked with no year before June 15, both now say to ask for last year.
- **Job pay counts for the year you typed it in.** Job pay is one number in Settings, "this year's", and in January it kept counting for the new year: with $80,000 of 2026 job pay, January's weeks set aside 8% for CPP instead of 11.5%, as if the job had already paid past CPP's ceiling for 2027, and $45 of driving on New Year's Day showed $3.60 of CPP though it is under the $3,500 exemption. In a new year the job pay now counts only once you type it for that year, and Get more back says "Add your job pay for 2027". Typed again, last year's stays with last year for tax time.
- **The odometer reminder for the new year comes even if the laptop was off on Jan 1.** It was sent on New Year's Day only, so with the laptop off that day it never came. It now comes the first time the laptop is on from Jan 1 to Jan 14, once, while the year's first reading still counts.
- **The year doesn't say the car has no value when it does.** In January, before the year had two odometer readings, asking your assistant for the year said "CCA: none (no car value in Settings, or the car is leased)". It now says depreciation counts $0.00 until the business use is known from the odometer.
- **"Close to $30,000" doesn't come back at midnight on New Year's Day.** Told on Dec 30, the same GST/HST notice came again at 12:02 AM on Jan 1 with nothing changed, because it went once a calendar year (and pay brought in from Budget it at 3 AM could send it then). It now comes once each time your pay gets close to the line or over it, after 9 in the morning, and again a year later if it still is.

## v1.3.0 · December 8, 2026

**Know if an offer is worth taking before you tap Accept, in any app.**

### New
- **Check an offer with a double tap.** When an offer pops up in Instacart, Uber Eats, DoorDash, Skip or any other app, double-tap the back of your iPhone. A Shortcut reads the offer on the phone and Drive it answers in one line: "Take it", "Maybe" or "Skip it", with what it pays an hour after gas and wear. It can show it as a notification or say it out loud in the car, and "Hey Siri, Check offer" works too. Only the offer's words are sent to Drive it, never the picture. Set it up in Settings, Offers from your iPhone.
- **Paste an offer.** Is an offer worth it? now has a Paste the offer button and a box for the offer's words. Drive it fills in the pay, km, minutes and items it finds, from any app.
- **Minutes when the offer doesn't show them.** Instacart shows the km and items but not the time. Drive it now guesses it from the km, the items and the drop-offs, and says it is a guess.
- **Checked today.** Every offer you checked today is listed with its pay per hour. Tap the one you took to add it as a batch.
- **Your assistant can check an offer too.** check_batch takes the offer's words as they are on the screen.

### Improved
- Reads miles as km, "Deliver by 6:45 PM" as minutes, French Canadian amounts like 24,50 $, and adds the way to the pickup to the trip when an app shows them apart. Today's or the week's earnings on the same screen are left out.

## v1.2.0 · December 8, 2026

**A laptop page that matches your other apps, and fewer taps on Home.**

### Improved
- **The odometer list is one line a day.** Drives, Odometer used to list every reading, two for each drive, and stopped after sixty. Each day now has one line with where the odometer started and ended and the km driven that day, so the whole year fits on a page.
- **The main card leads the left column on a laptop.** Tax saved used to stretch across the whole page above both columns. It now sits at the top of the left column with Drives to sort level beside it, the same layout as Budget it and Split it, so more shows without scrolling.
- **Every found charge on Home.** When the bank found only one or two more charges than Home had room for, you had to tap "See all" to answer them. Home now shows them all; the button only appears for a longer list.
- **Switches that look like switches.** In Settings, "Driving between batches", "Getting to the first store and home" and "Registered for GST/HST" were square tick boxes. They are now the same sliding switches as in Home it and Split it.
- **Settings you can read in one go.** The small grey explanations sat inside the labels and broke over two or three lines. Each one is now a single line under its box.
- **Pop-ups on a laptop lose the drag handle.** The small bar at the top of a pop-up is for dragging it down on a phone. On a laptop it is gone, the same as in Split it and Budget it.
- **Cost choices fill their rows.** The choices under Add a cost run edge to edge, so the last one is no longer left alone at the side.
- **Other trips have a heading with the count and the km.** Drives, Other now reads "Trips you added" with how many there are and what they add up to, the same as each day on the Drives list.
- **Add a batch from an empty Days list.** When there are no batches yet, the button to add one sits right under the note.
- **Enter saves on a laptop.** In a pop-up, pressing Enter in a box presses its main button (Save, Add), so you can type the km and press Enter. In a drive's pop-up, Enter in Where to or Why saves it as a business trip. On a phone the return key still only puts the keyboard away.
- **Buttons answer the mouse.** On a laptop, a button changes shade when the pointer is over it, so you can tell what a click will hit. Touch screens are unchanged.

### Fixed
- **The join page shows Drive it's own logo.** A friend opening an invite link saw the Split it logo beside the name Drive it, and a blank icon in the browser tab. Both are Drive it's now.
- **An empty list reads top to bottom on a laptop.** With nothing to show yet, the explanation, its button and the "nothing yet" note were spread over both columns, and a sentence could break from one column into the other. They now run down the left column in order.
- **Details under a title start level.** In a trip's pop-up and on the car line, the small line of details (time, km, odometer) started a little further in than the text around it. It now lines up.
- **A short window keeps every tab.** With the phone on its side, or a laptop window that is short or zoomed in, the side bar ran off the bottom and Costs and Settings could not be reached. The bar now tightens to fit, and scrolls if it still cannot.

## v1.1.1 · December 8, 2026

**Each week shows what you earned in it.** With pay arriving the week after the work, a week's number could be half as much again as you earned, or drop to $0 once it was paid.

### Fixed
- **A week is the work done in that week.** A deposit used to count in the week it landed, on top of that week's own batches it had not reached yet, while the batches it paid for dropped out of their own week. With pay every Wednesday, Monday morning's "Last week" could read $900 for a $600 week, with the hourly rate and the tax set-aside too high to match, and an older week fell to $0 once its deposit came in. A week now shows its own batches, paid or not. Pay added in one sum still shows in the week it came when no batch stands for it (another app's pay, or a week you didn't log batch by batch). The year, the tax numbers and the GST line are unchanged: they still count each dollar once.
- **Pay per hour is for the hours you logged.** Pay added in one sum (another app's pay, or a deposit with no batches logged behind it) has no hours, but it was divided by the week's hours anyway: 50 minutes of batches and $300 from another app read as $393 an hour. That pay still counts as money earned, and stays out of the hourly figure, for the week, the weekly notice and the year.
- **Pay per hour by store.** A batch logged without its minutes added its pay to the store's hourly figure and no time: two $20 batches, one of them timed at an hour, read as $40 an hour. Per hour and per km now use only the batches that have a time or a distance.
- **Gas per km counts every fill-up.** A fill-up saved without its odometer reading was left out of the gas cost per km, so driving looked cheaper than it was. Its money now counts when it falls between two fill-ups that have readings.
- **February 30 is not a day.** A trip, a cost or pay dated on a day that doesn't exist (February 30, April 31) was saved and counted in the wrong week. It is now refused, in the app and from your assistant.
- **An assistant's retry doesn't count twice.** When an assistant sent the same batch, pay, cost or trip again within two minutes (it does that when an answer is slow), it was saved twice and counted twice in the week, the year and the tax lines. The second one is now answered with "Already added a moment ago" and nothing is added. A real second one goes through when the assistant says so.
- **A personal errand in the middle of work is not work km.** When one drive in a work period came in without its km, the period's km were taken from the odometer at its first and last drive. A drive in between that you had marked personal was inside that span and counted as business km in the logbook. Its km now come off. A drive you marked business is counted once, not twice.
- **The year for taxes, asked in January.** An assistant asking for your tax year with no year named got the new, still empty year. The answer now adds that last year is the one to ask for.
- **A year that is a slip of the finger.** A cost, a trip or pay dated in 2062 or 0206 was saved and counted in a tax year nobody opens. A date before 2020 or more than a year ahead is now refused, with "The year 2062 doesn’t look right. Check the date."
- **"False" means no.** A yes or no sent by an assistant as a word was misread: a bank charge marked work "true" was answered "Added as a cost" and left out. The words "true" and "false" are now read as meant and anything else is refused.
- **"0% business use" with no odometer.** Before the year's odometer readings are in, the year for taxes told an assistant "84 business of 0 total = 0% business use", as if none of the driving was for work. It now says the total isn't known yet and that gas and the other car costs count $0 until it is.
- **"Yesterday" is a day.** An assistant logging gas "yesterday" or a trip "today" was told to send a date like 2027-03-14, which it doesn't always know. Drive it now works out today and yesterday itself, and "last week" for the week summary.

## v1.1.0 · December 6, 2026

**Settings that match your other apps, and a shorter Taxes page.**

### Improved
- **Look is one switch.** In Settings, Auto, Day and Night are one switch with three parts, the same as in Split it, Budget it and Home it.
- **The same names for the same things.** The Settings groups are called Reminders and Your other apps and assistants, as they are in your other apps.
- **Kilometres without the zeros.** On Taxes, the lines that make up your business kilometres only show when they have something in them, so "On batches 0 km" no longer takes a row.
- **Found charges in two lines.** A charge found in your bank takes two lines instead of four: the name and the amount, then the day with Not work and Work beside it, the same shape as a drive to sort. More of them fit on one screen.
- **Pictures on Add.** Each choice on the Add sheet has a small picture beside its name (a pump for gas, a car for a drive, a dial for the odometer), so you find the one you want without reading.
- **Total km reads cleanly.** The odometer readings sit on their own small line under Total km instead of wrapping in the middle of a bracket.
- **Laptop columns start on one line.** On Home on a laptop, "Found in your bank" on the left sat lower than "Drives to sort" on the right. Both headings now start level.
- **Add and Cancel stay in reach.** On a long form such as Add gas, the Cancel and Add buttons ran off the bottom of the phone. They now stay at the bottom of the sheet while the fields scroll behind them.

## v1.0.1 · December 6, 2026

**Numbers you can trust.** A pass over how Drive it counts pay, reads the bank and logs drives, with the mistakes found fixed.

### Fixed
- **Gas, insurance, parking and car care are picked up from the bank.** Budget it files these in smaller categories (Gas inside Transport, Insurance inside Home & bills), and Drive it only asked for the big ones, so almost no car cost was ever found. It now asks for each.
- **Pay is counted once.** A batch you added and the weekly deposit that paid for it used to both count as income, which doubled the tax to set aside and could set off the $30,000 GST/HST warning early. A batch now counts only until its deposit shows up (a deposit on the batch’s day or in the 10 days after it). Deposits from your other apps always count.
- **Names from the bank have no quote marks.** A fill-up read `"PETRO-CANADA 1234"` with the quotes; a charge with a second currency or a bar in its name is read correctly too.
- **One drive, not two, when the phone calls twice.** If the Shortcut ran twice in the few seconds the odometer takes to answer, two drives started and one never ended.
- **The odometer is read again after a drive.** The car reports to Hyundai when it is switched off, which can be a few minutes after your phone has left it, so a drive could be saved as 0 km. Drive it asks again 4 and 12 minutes later and corrects the end reading and the km, as long as no other drive has started.
- **The Monday summary comes without batches.** It was only sent in weeks with batches; it now comes when there were drives or pay too.
- **Sorting a trip again through an assistant undoes the old sort.** A drive that had been put in the logbook with a where and why kept counting as business after it was marked personal. The logbook row now goes with it, and a trip of several drives goes in the logbook whole, with all its km.
- **A business drive keeps its km when its logbook row is deleted.** They used to drop out of the year.
- **“What needs me” mentions the missing odometer reading** in a year with drives or pay but no batches.
- **Assistants are told when they send the wrong thing.** A list or an object where a store or a note belongs is refused with what is wrong (“store has to be text”) instead of being saved as “[object Object]”.

### Security
- **The key to Home it or Budget it can be typed in instead of written on the command line.** `link-home` and `link-budget` ask for it when `APP_KEY` isn’t set, so it doesn’t sit where other programs on the computer could read it. Home it’s `apps link` sends it that way and now links Drive it to Budget it too.

For anyone running their own: `ODO_AGAIN_MINUTES` in drive-it.env changes when the odometer is read again after a drive (default `4,12`).

## v1.0.0 · December 4, 2026

**The first Drive it: a logbook that keeps itself, what a day of driving really paid, and the year's numbers for tax time.** Made for delivery driving in Ontario with your own car.

### New
- **Built to save tax.** Home opens on what your write-offs have saved you this year, and a "Get more back" list of what is missing, each with what it is worth: this month's insurance, loan interest or phone bill (one tap adds the same as last time), gas with no receipt, the car's value for depreciation, drives still to sort. Costs has one-tap buttons for every kind and a list of write-offs people forget.
- **No shift to start.** Your phone logs every drive, and your batches say when you were working. Drive it puts them together: the drive to your first store, the drives during and between batches, and the drive home all count as business by themselves. Your working day runs from your first batch to your last.
- **The odometer from the car.** Link Home it once and Drive it reads the odometer, fuel and range from the car at the start and end of every drive, through the Bluelink sign-in Home it already has. No typing, and Drive it never sees your Hyundai password. You can always type a reading instead.
- **Every drive, logged by your phone.** An iPhone Shortcut tells Drive it when your phone joins and leaves the car's Bluetooth. Every drive waits in Drives to sort for one tap, Business or Personal, with All business for a whole day. Drives with only a short stop between them (15 minutes, or what you set) show as one trip, and you can join or split trips yourself.
- **Pay and car costs from the bank.** Link Budget it and the deposits from Instacart and your other delivery apps (Uber Eats, DoorDash, SkipTheDishes) come in by themselves, each once. So do fill-ups at gas stations. Charges that may be car costs (insurance, parking, 407 tolls, repairs, car washes, your phone plan) wait under Found in your bank for one tap: Work or Not work. Or add pay in one sum each week. Batches are optional.
- **Batches.** Add each batch with the store, pay, tip, km and minutes from Instacart's pay details. Stores you've been to are one tap.
- **Is it worth it?** Type an offer's pay, tip, km and minutes and see what's left per hour after gas and wear, against your own goal.
- **Real pay.** Every day and week shows what you earned after what the km cost you. Gas per km comes from your own fill-ups once you've logged three; until then it's an estimate you can set.
- **The CRA logbook.** One row per work period and per other business trip, with the date, where, why and the km, plus the odometer at the start and end of the year. Driving on batches, between batches, and from home to the first store and back home all count as business, each on its own line.
- **Other trips and odometer readings.** Log a business drive by hand, and add a reading any time.
- **Car costs.** Gas, insurance, maintenance, repairs, tires, registration, loan interest, lease, car washes, parking, tolls, supplies and your phone, each with an optional receipt photo. Costs shared with personal driving count by your business-use %; work-only costs count in full.
- **Taxes.** The year laid out for the T2125 form: income, each expense line, business-use % from the logbook, depreciation (Class 10 and 10.1 with the CRA's ceiling), an estimate of CPP for the self-employed, and how much to set aside.
- **GST/HST watch.** Your pay over the last four quarters against the $30,000 small-supplier line, with a warning as you get close and when you pass it.
- **Minimum pay check.** A batch that paid less than Ontario's minimum wage for its minutes, tips not counted, is flagged, and the week adds them up.
- **Car care by km.** Oil, tire rotation, cabin filter and brakes count down from the odometer, on the shorter schedule city delivery driving needs.
- **When it pays, and where.** A week grid of your real pay per hour, and your stores ranked.
- **Spreadsheet files and print.** The logbook, costs and batches for a year as CSV files for an accountant, and a clean printed Taxes page.
- **Reminders.** Your week on Monday, car care that's due, the GST/HST line, and the odometer at New Year.
- **Assistants.** Connect Claude, Muse or another assistant (MCP) to log batches from a screenshot of your pay, sort drives, add costs, and ask about your week or your year. Nothing inside Drive it uses AI.
- **Part of your apps.** The "Your apps" button opens Split it, Budget it and Home it, already signed in.
- Works offline and installs on your phone's home screen, with shortcuts for Is it worth it?, Add batch and Add gas. Light and dark.
- **Plain names, nothing cut off.** A fill-up the bank calls “PETRO-CANADA 1234” reads Petro-Canada, and “MAPLEBEAR INC” reads Instacart. Long names wrap instead of being cut off, a drive’s start and end time always show in full, and the dots between details never hang at the end of a line.

### Security
- Each person's drives, batches, costs and settings are theirs alone: nobody else on the same laptop can read or change them, and receipt photos open only for the person who took them.
- The key that links Home it is kept sealed on the laptop.
- Sign-in, backups (with optional locked copies off the laptop), two-step codes and the assistant sign-in are the same hardened ones Split it and Budget it use.

### Known issues
- Reading the odometer from the car depends on Home it having the reading. Until that is confirmed on your car, type it in.
- The tax numbers are estimates for one car and one province (Ontario). They are not tax advice.
- The 2027 CRA limits were not published when this was written; 2026's are used until they are added.
