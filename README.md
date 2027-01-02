<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
  <img src="brand/logo-light.svg" alt="PolicyDesk" height="72">
</picture>

The desk of an insurance agent in India: every client, policy and premium in one place, and reminders on WhatsApp.

<a href="#try-it"><kbd>&nbsp;<br>&nbsp; Try it &nbsp;<br>&nbsp;</kbd></a> &nbsp;
<a href="#set-it-up"><kbd>&nbsp;<br>&nbsp; Set it up &nbsp;<br>&nbsp;</kbd></a> &nbsp;
<a href="https://github.com/naveenchander30/PolicyDesk/releases/latest"><kbd>&nbsp;<br>&nbsp; Get the Android app &nbsp;<br>&nbsp;</kbd></a>

<a href="docs/video/policydesk.mp4"><img src="docs/video/policydesk.webp" width="100%" alt="The PolicyDesk video: a late premium is found, marked as paid, and five clients are reminded on WhatsApp with one click"></a>

## What it does

**Enter a client by hand.** [The client services guide](docs/client-services.md) covers customer IDs, company search, insurance, tickets, visas, passports and recording a full or part payment.

**See who to call first.** Today lists the late premiums, how many days are left to pay them, and what is due in the next 30 days. One click marks a payment as paid.

![Today: the money that is late, and the days on which more is due](docs/images/today.png)

**Remind everyone at once.** In WhatsApp settings you can enable automatic reminders for the day ten days before payment. For a manual batch, PolicyDesk finds the clients whose payment is late or due within 10 days and shows you who gets what. One click sends each of them their own WhatsApp message, with their policy, the amount and the date. Anyone you reminded in the last 3 days, or who has not agreed to messages, is left out.

**Answer in the same place.** Replies arrive next to the client's open payments. You write as you do in WhatsApp, and see when a message was read. Notifications tell you about new messages, and each morning about payments.

| Reminders | A chat |
|---|---|
| ![Bulk reminders: five clients are ready, with one button that sends all five](docs/images/reminders.png) | ![A chat, with the open payments beside it](docs/images/chat.png) |

This part needs a [WhatsApp Business number from Meta](docs/meta-account.md), and Meta charges a little for each reminder. Without one, "Message on WhatsApp" opens your own WhatsApp with the text ready, for free.

**Bring the Excel file you already have.** Its columns can have any names. PolicyDesk works out what they are, asks when it is not sure, and remembers your answer. You see everything before it is saved, and can take an import back.

**And the rest of the work:**

- **Clients** with their policies, documents, family and history. Find them by name, phone, policy or vehicle number.
- **Payments** are created from the premium and how often it is paid. Due lists can be printed.
- **Commission** compares what each insurer should pay with what came in.
- **Sign in** with a password, with Google, or [with Google only](docs/setup.md#sign-in-with-google). You decide which accounts get in.
- **An Android app** with the same clients, policies, payments and messages.

[What each app can do](docs/features.md) has the full list.

## Try it

You need [Node.js](https://nodejs.org) 22.13 or newer. [Download PolicyDesk](https://github.com/naveenchander30/PolicyDesk/archive/refs/heads/main.zip), unpack it, open a terminal in its folder and run:

```bash
npm run demo
```

Your browser opens with made-up clients, payments and chats, so you can press every button. You need no account. The first start takes a minute or two.

## Set it up

Your records are kept in a database of your own at Supabase, which is free for this size. You need Node.js and the folder from above.

1. Make a free account at [supabase.com](https://supabase.com).
2. In the PolicyDesk folder, run `npm run setup`. It asks for an access token and says where to get it, then for the email and password you want to sign in with. It does the rest.
3. Run `npm start`, and sign in.

PolicyDesk now works on this computer. To reach it from anywhere, and from the Android app:

4. [Put it online](docs/online.md), for example with a free Netlify account.
5. In PolicyDesk, open **More > Phone app** and point your phone at the code.

Two things you can add whenever you like: [signing in with Google](docs/setup.md#sign-in-with-google), and [a WhatsApp Business number](docs/meta-account.md).

You can run `npm run setup` again at any time. It finishes what is missing and deletes nothing. After an update of PolicyDesk it brings the database up to date and offers to save a copy of your records first.

## Good to know

- Every agent sees only their own records. The database enforces this, and `npm run setup -- --check` tells you whether it does.
- Amounts are in rupees, and every date is a day in India.
- The days left to pay late follow the [rules of the regulator](docs/grace-periods.md). The policy document decides, and you can set other days for each policy.
- A free Supabase project is paused after a week in which nobody uses it. You wake it up in the Supabase dashboard.
- There are no accounts for staff. [Why, and how they could be built](docs/staff-accounts.md).

## More

| For using it | For developers |
|---|---|
| [Setting up, updating, and doing it by hand](docs/setup.md) | [Running, testing and the structure of the code](docs/development.md) |
| [Putting it online](docs/online.md) | [What the database guarantees](docs/database-contract.md) |
| [The Android app](docs/try-on-a-phone.md) | [Screens, functions and routes](docs/plan-screens.md) |
| [Getting a WhatsApp Business number from Meta](docs/meta-account.md) | [Design](docs/design.md) |
| [WhatsApp messages](docs/whatsapp.md) | [Releasing the Android app](docs/release.md) |
| [Days to pay late](docs/grace-periods.md) | |

## Licence

PolicyDesk is free software under the [GNU Affero General Public License, version 3 only](LICENSE). Copyright (C) 2026 Naveen Chander.

You may use, change and share it. If you pass it on, or let others use your changed version over a network, you must offer them its complete source code under the same licence.
