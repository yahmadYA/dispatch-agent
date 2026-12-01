/*
 * Mail relay for the dispatch demo. Runs under YOUR Google account and sends email from your Gmail.
 *
 * Setup (about 5 minutes):
 *  1. Go to https://script.google.com and click New project. Paste this whole file over the default code.
 *  2. Change SECRET below to a long random password (you will paste the same password into Cloudflare).
 *  3. Click Deploy > New deployment > type "Web app". Execute as: Me. Who has access: Anyone. Click Deploy.
 *  4. Approve the permission prompts (Google warns the script is unverified; choose Advanced > Go to project).
 *  5. Copy the Web app URL (ends in /exec). That is MAIL_RELAY_URL in Cloudflare.
 *
 * If you change this code later, use Deploy > Manage deployments > edit > New version, so the URL stays the same.
 * Consumer Gmail accounts can send roughly 100 emails a day this way, far more than the demo needs.
 */
var SECRET = "CHANGE-ME-to-a-long-random-password";

function doPost(e) {
  try {
    var msg = JSON.parse(e.postData.contents);
    if (!msg || msg.secret !== SECRET) return reply_({ ok: false, error: "bad secret" });
    if (!msg.to || !msg.subject || !msg.body) return reply_({ ok: false, error: "missing to, subject or body" });
    MailApp.sendEmail({ to: String(msg.to), subject: String(msg.subject), body: String(msg.body), name: "Dispatch agent" });
    return reply_({ ok: true });
  } catch (err) {
    return reply_({ ok: false, error: String(err) });
  }
}

function doGet() {
  return reply_({ ok: true, service: "dispatch mail relay" });
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
