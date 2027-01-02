# WhatsApp messages

The web app can message clients in two ways: from the agent's own WhatsApp, which needs no setup, and over a connected WhatsApp Business number.

## Connect a WhatsApp Business number

**[Get a WhatsApp Business number from Meta](meta-account.md)** has every step, from the first account to the first message. This is what it needs from PolicyDesk:

"Message on WhatsApp" works without any of this. The Messages screen and sending reminders in one go need a number on Meta's official WhatsApp Cloud API.

1. The web server needs a secret key, `POLICYDESK_SECRET_KEY`. `npm run setup` makes one in `apps/web/.env.local`. Copy the same one to the place where [PolicyDesk is online](online.md), and keep a copy. If it changes, Settings and Messages say so, and each agent has to enter the access token and the app secret again.
2. The site needs a public address that starts with `https://`, or Meta cannot deliver messages.
3. Meta asks for the address of a privacy policy. PolicyDesk has one at `/privacy`. Set `POLICYDESK_BUSINESS_NAME` and `POLICYDESK_CONTACT_EMAIL` on the web server, so that it names your business, and read it once: it has to be true for the way you work.
4. Each agent opens Settings, follows the steps there, and connects their own number. A new number has to be registered with WhatsApp first. Meta's dashboard usually does that when you add the number. If it did not, PolicyDesk does it with a PIN of 6 digits that the agent chooses. It becomes the number's two-step verification PIN and is not stored, so the agent has to write it down.

The number stops working in the normal WhatsApp and WhatsApp Business apps, so use a separate one. Meta charges for templates, and for replies above a monthly number: see [Meta's prices](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing).

**Coming from an older version:** `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_ACCESS_TOKEN` are no longer read. Remove them, set `POLICYDESK_SECRET_KEY`, and enter the same two values, the WhatsApp Business account ID and the app secret under Settings. Until then no reminders are sent.

Permissions are new as well. Nobody is reminded before it is recorded that they agreed, also when they had reminders before. **More > Payment reminders** lists these clients under "Permission not recorded", and records it for several at once.

## Try it without Meta

`npm run demo` has a connected number and a few chats. "Write as a client" at the top of each page opens the page that plays the clients' phones.

To try connecting a number with a project of your own:

```bash
npm run demo:whatsapp -w policydesk-web            # a stand-in for WhatsApp, on this computer only
WHATSAPP_DEMO_URL=http://localhost:3200 npm run dev:web
```

Open http://localhost:3200. The page shows what to enter under Settings, and then plays the clients' phones. `POLICYDESK_SECRET_KEY` has to be set in `apps/web/.env.local` too. Use a Supabase project for testing, because the messages are saved like real ones.

## Notifications

In **Settings > Notifications** each browser can be told about new messages at once, and about payments that are due or late once a day after 9 in the morning. The keys for this come from `POLICYDESK_SECRET_KEY`, so there is nothing else to set. If that key changes, turn notifications on again.

On an iPhone, first add PolicyDesk to the Home Screen and open it from there. The morning notice needs a server that keeps running, such as your own. Netlify and Vercel start one only for a visit, so there you hear only about messages.

The Android app gets the same notifications through Google's Firebase, which needs [two files from Google](release.md#notifications). They show the client's name and the beginning of the message. Those of a browser are encrypted for that browser alone. Google could read those of the app on the way, and the page `/privacy` tells your clients so.

## Who may be messaged

- **Within 24 hours** of a client's last message, any text can be sent. This is WhatsApp's rule, and the server checks it too.
- **After that** only templates that Meta has approved. PolicyDesk offers those in the category "Utility" with gaps in the main text only.
- **Templates and reminders need a recorded permission**, because Meta requires that clients agreed first. Record how a client agreed on their page, or for several clients at once under **More > Payment reminders**.
- **A client who writes "STOP"**, or for whom you switch messages off, gets no templates, no reminders and no "Message on WhatsApp". You can still answer what they write within 24 hours. "START" allows messages again. It counts for every client who has that number at that moment, and stays when their number is changed or the conversation is deleted.
- **Other words for "stop"** are understood too, such as "don't message me" or "message mat bhejo". When a short message only might mean it, PolicyDesk asks you at the top of the page.
- **Two clients with one number:** PolicyDesk asks which one it is and never guesses.

For automatic reminders, turn on **Send WhatsApp reminders 10 days before payment** in Settings. The server runs the check every ten minutes from 9 am until 8 pm in India. It groups the outstanding amounts due exactly ten days later by client. If you miss that day, you can still send a manual reminder. See [the service guide](client-services.md) for the template wording and eligibility rules.

A client is due a manual reminder when a payment on an active policy or service is overdue or due within the next 10 days, unless one of those payments had a reminder in the last 3 days. The database checks permission, payments and recent reminders once more just before each one is sent. A message from your own WhatsApp counts once you say that you sent it.

Reminders use a template named `payment_reminder_detail` in English (language code `en`), with two gaps in its body: the client's name, and one line that lists the payments. Settings has a text to copy. Keep offers out of it: under Indian rules they turn a service message into advertising.

## What is stored

- **Connection:** the phone number ID, account ID, name, number and quality. The access token and the app secret are encrypted with a key that only the web server has.
- **Conversation:** the client's phone number or WhatsApp user id, their WhatsApp name, and when they last wrote.
- **Messages:** text, time, status, and why one failed.
- **Received files:** pictures, voice messages, PDF, Word and Excel files up to 16 MB, in a private Supabase Storage folder for each agent. They are saved while the Messages screen is open. One that is too large or gone says so, and does not hold up the others. WhatsApp keeps a file for 7 days only, so open it at least once a week.
- **Permissions:** who agreed or said stop, when and how. Entries are only added. The database lets nobody change or remove one, except together with its client.

"Delete conversation" removes its messages and files. Permissions and the reminder log stay, so nobody is messaged against their wish or reminded twice. Supabase's own backups keep deleted data until they expire. Nothing is deleted automatically.

## How it is kept safe

- The browser never talks to Meta and never gets the token or the app secret back.
- WhatsApp delivers to an address with a random part of 43 characters, one per connection. The signature is checked over the exact bytes before anything is read.
- A delivery comes without a signed-in agent. The web server therefore has one way in: the database function `receive_channel_events`, which only accepts data for one connection, and only with a key that the server works out from `POLICYDESK_SECRET_KEY`. The database keeps a hash of that key. No Supabase service key is used.
- Requests that send or change something are accepted only from pages of this site.
- Deliveries can repeat and arrive in any order. Large ones are recorded in parts, and one update that cannot be stored does not keep out the rest. Each message is recorded once, and a status only moves forward.
- An outgoing message is recorded before it is sent, and its id is accepted once. When WhatsApp's answer gets lost, or WhatsApp fails without a clear reason, the message says "Not sure if it was sent" and is not sent again.
- A received file has to be what it claims to be. HTML and SVG are never opened, and a link to a file works only for the signed-in agent it belongs to.

New messages appear by asking the database every 5 seconds whether something changed, and once a minute on other pages. Only a change in the list loads the screen again. "Delivered" and "read" update just the open chat. It stops while the page is hidden. This follows the same access rules as everything else and needs no further setup, unlike Supabase Realtime.

## Not built

- **Connecting with one button** (Meta's Embedded Signup), and **keeping the number in the WhatsApp Business app** at the same time (coexistence). For both, the owner of PolicyDesk must first become a Tech Provider with Meta. A connection already belongs to one agent and has its own address, so only the way to connect would change.
- **Other channels.** The tables have a `channel` column, and the chat screens do not depend on WhatsApp's formats.
- Broadcasts, chatbots and sending files.
