type EmailOutcome = { accepted?: number; noEmail?: number; failed?: number };

export function walkoverReturnPath(awarded: number, emails: EmailOutcome = {}) {
  const query = new URLSearchParams({ walkover: awarded === 1 ? "1" : "3" });
  for (const key of ["accepted", "noEmail", "failed"] as const) {
    const count = emails[key];
    if (count === 1 || count === 2) query.set(key, String(count));
  }
  return `/outstanding-fixtures?${query}`;
}

export function walkoverReturnNotice(params: Pick<URLSearchParams, "get">) {
  const awarded = params.get("walkover");
  if (awarded !== "1" && awarded !== "3") return null;
  const count = (key: string) => Number(params.get(key)) === 2 ? 2 : Number(params.get(key)) === 1 ? 1 : 0;
  const accepted = count("accepted"), noEmail = count("noEmail"), failed = count("failed");
  return [
    `Walkover saved: ${awarded}–0.`,
    accepted ? `${accepted} of 2 emails accepted by Resend.` : "",
    noEmail ? `${noEmail} ${noEmail === 1 ? "player has" : "players have"} no email address on file.` : "",
    failed ? `${failed} ${failed === 1 ? "email" : "emails"} could not be sent.` : "",
  ].filter(Boolean).join(" ");
}
