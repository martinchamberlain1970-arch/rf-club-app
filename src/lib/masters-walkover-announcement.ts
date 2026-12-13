import { brandedEmail, escapeEmailHtml } from "@/lib/email-template";

export const mastersWalkoverAnnouncement = "masters_walkover_instructions_20261213";

export function mastersWalkoverAnnouncementEmail() {
  const subject = "Masters Pool & Snooker — claiming, forfeiting or rescheduling a fixture";
  const paragraphs = [
    "Please aim to play in your scheduled week. The four-week playing window is there to give you some flexibility, but rescheduling should be the exception.",
    "If you’ve played, please enter the result in Rack & Frame. If you need to move the match, agree a new date with your opponent and submit a reschedule request within the original playing window. The move is only confirmed once it’s approved.",
    "If the match won’t go ahead, open the fixture and use one of these options:",
    "A claim or forfeit doesn’t automatically award a win. I’ll review it first, and both players will be emailed if a walkover is awarded. Please don’t enter a score for a match that wasn’t played.",
    "After the deadline, I’ll review any pending submissions before making a decision. If there’s no result, claim, forfeit or approved reschedule, I’ll void the fixture and neither player will receive any points.",
    "Thanks for making time to play and for keeping the app up to date. It makes a real difference and saves me chasing both players.",
  ];
  const options = [
    ["Forfeit fixture", "if you’re conceding the match."],
    ["Claim fixture", "if you were ready to play and your opponent didn’t turn up, or if they’ve told you to take the win. Please add a short note explaining what happened."],
  ];
  const signoff = "Martin\nRack & Frame Masters Pool & Snooker";
  const text = ["Hi everyone,", ...paragraphs.slice(0, 3), options.map(([label, detail]) => `• ${label} ${detail}`).join("\n"), ...paragraphs.slice(3), signoff].join("\n\n");
  const paragraphHtml = paragraphs.map((paragraph) => `<p>${escapeEmailHtml(paragraph)}</p>`);
  const optionsHtml = `<ul>${options.map(([label, detail]) => `<li><strong>${escapeEmailHtml(label)}</strong> ${escapeEmailHtml(detail)}</li>`).join("")}</ul>`;
  const html = brandedEmail({
    eyebrow: "Masters Pool & Snooker", title: "Claiming, forfeiting or rescheduling a fixture", intro: "Hi everyone,",
    bodyHtml: [...paragraphHtml.slice(0, 3), optionsHtml, ...paragraphHtml.slice(3), `<p>${escapeEmailHtml(signoff).replace("\n", "<br>")}</p>`].join(""),
  });
  return { subject, text, html };
}
