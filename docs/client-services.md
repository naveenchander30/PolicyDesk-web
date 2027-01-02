# Manual entry for policies and other services

This is the workflow on `feature/client-services`. It works with an empty client list. No spreadsheet is needed.

## Add a customer

Choose **Add client** and enter the name and phone number. Use **Customer ID** for your own reference, such as `TN-0007`. It is optional. Leading zeros stay in place. The same ID cannot belong to two clients in your account, even with different capitalization.

## Schedule a payment

Open the client and choose **Add policy**. On the phone you can also start from the centre **+**. Choose a **Service type** and enter the company name if needed.

- For insurance, enter the start date and premium. **Expires on** defaults to the same day next year, or 28 February after leap day. You can change it. The default frequency is **Yearly**. For a one-year policy the payment falls on expiry. For monthly, quarterly or half-yearly payments, enter the amount for each instalment. The schedule counts back from expiry.
- For **Train ticket**, **Darshan ticket**, **Visa** or **Passport**, enter the amount and a service date. The service date defaults to today and is the day payment is needed. A reference number is optional. This creates one payment, with no insurance commission or renewal.
- A policy saved without a premium has no automatic charge until you enter an amount and expiry. Older policies keep their existing schedules. Signing dates already on file stay in the database.

Use **Policies** or **Payments** to search by customer ID, name, company, type or reference number. For long terms PolicyDesk creates instalments up to five years ahead and adds later ones as time passes.

## Record money received

On the phone, use **Record payment** and search for the customer. Choose the entry by service, date and balance. On the web, open **Payments** and use the actions on that row.

- **Part payment** adds only what you received now. For example, receiving ₹350 against ₹1,000 leaves ₹650 open. The payment keeps a running total and its original due date.
- **Full payment** or **Mark paid** settles the remaining balance. The paid entry shows the total received and the day it was settled.

Only add an extra payment for a separate charge. If the amount or date of a service changes after a receipt, check the existing payment. The app keeps the receipt and its date so that a correction cannot charge the customer twice.

## Enable the ten-day reminder

After installing this branch and database updates 016–018, connect WhatsApp in the web app. Have the English utility template `payment_reminder_detail` approved with general payment wording. In **Settings → WhatsApp**, turn on **Send WhatsApp reminders 10 days before payment**. The switch starts off. The web server must be running. The phone can be offline.

The server checks every ten minutes from 9 am until 8 pm in India. It sends one reminder per eligible customer for open amounts due exactly ten calendar days later. For a payment due on 21 January, that is 11 January. A charge entered after that day can still be included in a manual reminder.

Only active entries with a positive balance and recorded customer permission qualify. Recent reminders and unresolved opt-outs suppress sending. If a group contains tickets, visas or passports, the app skips the group when the approved template still says “insurance”. See [WhatsApp setup](whatsapp.md) for connection and permission details.
