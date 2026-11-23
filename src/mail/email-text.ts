import type { Language, SaasArea } from '../shared';

/**
 * Every sentence of GymPin's emails, in each language. English and French are final; the
 * Kinyarwanda (rw) and Swahili (sw) texts are drafts that need a native speaker's review
 * before launch. Names, amounts, dates and links are filled in by the functions.
 */
export interface EmailText {
  there: string;
  buttonFallback: string;
  sentBy: (gym: string) => string;
  footer: string;
  roles: Record<'OWNER' | 'ADMIN' | 'RECEPTIONIST' | 'TRAINER', string>;
  areas: Record<SaasArea, string>;

  verify: {
    subjectNew: string;
    subject: string;
    preheader: string;
    headingNew: (n: string) => string;
    heading: (n: string) => string;
    lineNew: string;
    line: string;
    button: string;
    valid: string;
    notYou: string;
  };
  reset: { subject: string; preheader: string; heading: (n: string) => string; line: string; button: string; valid: string; notYou: string };
  changed: { subject: string; preheader: string; heading: (n: string) => string; reset: string; changed: string; ifYou: string; ifNot: string };
  invite: {
    subject: (inviter: string, gym: string) => string;
    preheader: (gym: string, role: string) => string;
    heading: (gym: string) => string;
    line: (inviter: string | null, where: string, role: string) => string;
    hasAccount: string;
    noAccount: string;
    button: string;
    expires: (date: string) => string;
    notExpecting: string;
  };
  inviteCode: { subject: (code: string) => string; preheader: (gym: string) => string; heading: (code: string) => string; line: (gym: string) => string; valid: (min: number) => string; notYou: string };
  joined: {
    subject: (name: string, gym: string, role: string) => string;
    preheader: (name: string, email: string, role: string) => string;
    heading: (name: string, gym: string) => string;
    line: (first: string, name: string, email: string, where: string, role: string) => string;
    notExpected: string;
    button: string;
  };

  trial: { subjectToday: (gym: string) => string; subjectDays: (gym: string, days: number) => string; preheader: (date: string) => string; heading: (first: string, date: string) => string; line: (gym: string, plan: string) => string; dataSafe: string; button: string };
  invoice: { subject: (number: string, amount: string, due: string) => string; preheader: (amount: string, due: string) => string; heading: (number: string, gym: string) => string; line: (desc: string, amount: string, due: string) => string; howToPay: string; afterPaying: string; button: string };
  pastDue: {
    subject: (gym: string, number: string) => string;
    preheaderLater: (date: string) => string;
    preheader: string;
    heading: (number: string) => string;
    unpaid: (amount: string, gym: string) => string;
    pausedNow: (list: string) => string;
    pauseLater: (date: string, list: string) => string;
    alreadyPaid: string;
    button: string;
  };
  suspended: { subjectPaused: (gym: string) => string; subject: (gym: string) => string; preheader: string; headingPaused: string; heading: string; line: (amount: string, gym: string) => string; paused: (list: string) => string; noData: string; button: string };
  paid: { subject: (amount: string) => string; preheader: (amount: string, number: string) => string; heading: string; line: (amount: string, gym: string, number: string) => string; full: string; partial: string; button: string };
  rejected: { subject: string; heading: string; line: (amount: string, gym: string, reason: string) => string; check: string; button: string };
  billingStart: { subject: (gym: string, days: number) => string; preheader: (date: string) => string; heading: (first: string) => string; line1: string; line2: (gym: string, days: number, date: string) => string; button: string; questions: string };
  ended: { subject: (gym: string) => string; preheader: string; heading: string; line1: (gym: string) => string; line2: string; button: string; mistake: string };

  /** The platform admin stops, archives, restores or deletes a gym. what: "suspended" / "closed". */
  gym: {
    word: { SUSPENDED: string; DEACTIVATED: string };
    warnSubject: (gym: string, what: string, date: string) => string;
    warnLine: (gym: string, what: string, date: string) => string;
    nowSubject: (gym: string, what: string) => string;
    nowLine: (gym: string, what: string) => string;
    reason: (r: string) => string;
    dataKept: string;
    contact: string;
    activeSubject: (gym: string) => string;
    activeLine: (gym: string) => string;
    deleteSubject: (gym: string, date: string) => string;
    deleteLine: (gym: string, date: string) => string;
    deleteWhat: string;
    deleteContact: string;
    button: string;
  };

  /** GymPin's review of the gym for the public directory. */
  listing: {
    approvedSubject: (gym: string) => string;
    approvedLine: (gym: string) => string;
    /** Approved while the owner has listing switched off. */
    approvedOff: string;
    approvedButton: string;
    rejectedSubject: (gym: string) => string;
    rejectedLine: (gym: string) => string;
    rejectedNext: string;
    hiddenSubject: (gym: string) => string;
    hiddenLine: (gym: string) => string;
    hiddenKept: string;
    restoredSubject: (gym: string) => string;
    restoredLine: (gym: string) => string;
    button: string;
  };

  event: {
    guests: (n: number) => string;
    subjectWait: (title: string) => string;
    subject: (title: string) => string;
    headingWait: (title: string) => string;
    heading: (title: string) => string;
    lineWait: (first: string, who: string) => string;
    line: (first: string, who: string) => string;
    when: (x: string) => string;
    where: (x: string) => string;
    organised: (gym: string) => string;
    cancelButton: string;
    pleaseCancel: string;
    promotedSubject: (title: string) => string;
    promotedPreheader: (when: string) => string;
    promotedHeading: (first: string) => string;
    promotedLine: (title: string) => string;
    cancelledSubject: (title: string) => string;
    cancelledHeading: (title: string) => string;
    cancelledLine: (first: string, gym: string, title: string, when: string) => string;
    reason: (r: string) => string;
    sorry: string;
  };
}

const en: EmailText = {
  there: 'there',
  buttonFallback: 'If the button does not work, copy this link into your browser:',
  sentBy: (gym) => `Sent by ${gym} with GymPin`,
  footer: 'GymPin · gym management for Rwanda',
  roles: { OWNER: 'owner', ADMIN: 'admin', RECEPTIONIST: 'receptionist', TRAINER: 'trainer' },
  areas: {
    checkin: 'check-in at the door',
    members: 'adding and editing members',
    sales: 'selling memberships',
    payments: 'recording payments and refunds',
    classes: 'classes and bookings',
    messaging: 'sending messages and reminders',
    operations: 'expenses, equipment and tasks',
    settings: 'gym settings, branches and staff',
    member_page: 'members paying from their page',
  },
  verify: {
    subjectNew: 'Welcome to GymPin — confirm your email',
    subject: 'Confirm your email for GymPin',
    preheader: 'One click to confirm your email address.',
    headingNew: (n) => `Welcome to GymPin, ${n}!`,
    heading: (n) => `Hi ${n}, confirm your email`,
    lineNew: 'Your gym is set up. Please confirm this is your email address, so you can always get back into your account.',
    line: 'Please confirm this is your email address, so you can always get back into your account.',
    button: 'Confirm my email',
    valid: 'This link works for 24 hours.',
    notYou: 'If you did not create a GymPin account, you can ignore this email.',
  },
  reset: {
    subject: 'Reset your GymPin password',
    preheader: 'Choose a new password (link valid for 1 hour).',
    heading: (n) => `Hi ${n}, reset your password`,
    line: 'Someone (hopefully you) asked to reset the password for your GymPin account. Choose a new one here:',
    button: 'Choose a new password',
    valid: 'This link works for 1 hour and only once.',
    notYou: 'If you did not ask for this, ignore this email — your password stays the same.',
  },
  changed: {
    subject: 'Your GymPin password was changed',
    preheader: 'Your password was just changed.',
    heading: (n) => `Hi ${n}, your password was changed`,
    reset: 'Your GymPin password was reset with an emailed link, and all your devices were signed out.',
    changed: 'Your GymPin password was changed, and your other devices were signed out.',
    ifYou: 'If this was you, there is nothing to do.',
    ifNot: 'If it was not you, reset your password right away from the sign-in page and tell your gym owner.',
  },
  invite: {
    subject: (inviter, gym) => `${inviter} invited you to ${gym} on GymPin`,
    preheader: (gym, role) => `Join ${gym} as ${role}.`,
    heading: (gym) => `Join ${gym} on GymPin`,
    line: (inviter, where, role) => `${inviter ?? 'The gym'} invited you to work at ${where} as ${role}.`,
    hasAccount: 'You already have a GymPin account: open the link and sign in with your password to join.',
    noAccount: 'Open the link to set your name and password.',
    button: 'Accept the invitation',
    expires: (date) => `The invitation expires on ${date}.`,
    notExpecting: 'If you were not expecting this, you can ignore this email.',
  },
  inviteCode: {
    subject: (code) => `${code} is your GymPin code`,
    preheader: (gym) => `Your code to join ${gym}.`,
    heading: (code) => `Your code: ${code}`,
    line: (gym) => `Enter this code to finish joining ${gym} on GymPin.`,
    valid: (min) => `It works for ${min} minutes.`,
    notYou: 'If you did not try to join a gym, ignore this email — nobody can join without this code.',
  },
  joined: {
    subject: (name, gym, role) => `${name} joined ${gym} as ${role}`,
    preheader: (name, email, role) => `${name} (${email}) now has ${role} access.`,
    heading: (name, gym) => `${name} joined ${gym}`,
    line: (first, name, email, where, role) => `Hi ${first}, ${name} (${email}) accepted the invitation and now works at ${where} as ${role}.`,
    notExpected: 'If you did not expect this, remove their access from the staff page right away.',
    button: 'Open staff',
  },
  trial: {
    subjectToday: (gym) => `Your GymPin trial for ${gym} ends today`,
    subjectDays: (gym, days) => `Your GymPin trial for ${gym} ends in ${days} days`,
    preheader: (date) => `Trial ends on ${date}.`,
    heading: (first, date) => `Hi ${first}, your trial ends on ${date}`,
    line: (gym, plan) => `${gym} is trying GymPin ${plan}. To keep working without a break, choose a plan and pay the first invoice before the trial ends.`,
    dataSafe: 'Your members, payments and history stay exactly as they are.',
    button: 'Choose a plan',
  },
  invoice: {
    subject: (number, amount, due) => `GymPin invoice ${number}: ${amount} due ${due}`,
    preheader: (amount, due) => `${amount} due on ${due}.`,
    heading: (number, gym) => `Invoice ${number} for ${gym}`,
    line: (desc, amount, due) => `${desc}: ${amount}, due on ${due}.`,
    howToPay: 'How to pay:',
    afterPaying: 'After paying, tap "We paid" on the invoice and enter the transaction ID so we can confirm it.',
    button: 'View the invoice',
  },
  pastDue: {
    subject: (gym, number) => `Payment overdue for ${gym} — GymPin invoice ${number}`,
    preheaderLater: (date) => `Pay before ${date} to avoid interruption.`,
    preheader: 'Please pay the open invoice.',
    heading: (number) => `Invoice ${number} is overdue`,
    unpaid: (amount, gym) => `${amount} for ${gym} is still unpaid.`,
    pausedNow: (list) => `Paused until it is paid: ${list}.`,
    pauseLater: (date, list) => `From ${date}, these will also be paused: ${list}. Your data stays safe.`,
    alreadyPaid: 'Already paid? Tap "We paid" on the invoice so we can confirm it.',
    button: 'Pay now',
  },
  suspended: {
    subjectPaused: (gym) => `Some GymPin features are paused for ${gym}`,
    subject: (gym) => `GymPin invoice for ${gym} is still unpaid`,
    preheader: 'Your data is safe. Pay to continue.',
    headingPaused: 'Paused until the invoice is paid',
    heading: 'Your invoice is still unpaid',
    line: (amount, gym) => `The GymPin invoice of ${amount} for ${gym} was not paid in time.`,
    paused: (list) => `Paused for now: ${list}. Everything else keeps working, and your staff can still see all your data.`,
    noData: 'No data is deleted. As soon as the payment is confirmed, everything works again.',
    button: 'Pay now',
  },
  paid: {
    subject: (amount) => `Payment received — thank you (${amount})`,
    preheader: (amount, number) => `${amount} for invoice ${number}.`,
    heading: 'Payment received',
    line: (amount, gym, number) => `We received ${amount} from ${gym} for invoice ${number}.`,
    full: 'The invoice is paid. Thank you!',
    partial: 'Part of the invoice is still open — see the details on the billing page.',
    button: 'Billing',
  },
  rejected: {
    subject: 'We could not confirm your GymPin payment',
    heading: 'Payment not confirmed',
    line: (amount, gym, reason) => `We could not confirm the payment of ${amount} reported by ${gym}: ${reason}`,
    check: 'Please check the transaction ID and report it again, or contact us.',
    button: 'Billing',
  },
  billingStart: {
    subject: (gym, days) => `GymPin plans are starting — ${gym} has ${days} free days`,
    preheader: (date) => `Free until ${date}, then choose a plan.`,
    heading: (first) => `Thank you for using GymPin, ${first}!`,
    line1: 'GymPin has been free during early access. We are now starting paid plans, so we can keep improving it and support your gym.',
    line2: (gym, days, date) => `${gym} keeps everything free for ${days} more days, until ${date}. Before then, choose the plan that fits you — nothing changes for your members, payments or history.`,
    button: 'See the plans',
    questions: 'Questions? Just reply to this email.',
  },
  ended: {
    subject: (gym) => `Your GymPin subscription for ${gym} has ended`,
    preheader: 'Your data is kept. Pick a plan any time to continue.',
    heading: 'Your GymPin subscription has ended',
    line1: (gym) => `The GymPin invoice for ${gym} stayed unpaid, so we ended the subscription and cancelled the unpaid invoice — you owe nothing for it.`,
    line2: 'Your members, payments and history are kept, and your staff can still sign in to see them. Pick a plan any time to continue where you left off.',
    button: 'Pick a plan',
    mistake: 'If this is a mistake, just reply to this email.',
  },
  gym: {
    word: { SUSPENDED: 'suspended', DEACTIVATED: 'closed' },
    warnSubject: (gym, what, date) => `${gym} will be ${what} on GymPin on ${date}`,
    warnLine: (gym, what, date) => `${gym} will be ${what} on GymPin on ${date}. From then on staff cannot sign in, and the gym page and member links stop working.`,
    nowSubject: (gym, what) => `${gym} has been ${what} on GymPin`,
    nowLine: (gym, what) => `${gym} has been ${what} on GymPin. Staff cannot sign in, and the gym page and member links are off for now.`,
    reason: (r) => `Reason: ${r}`,
    dataKept: 'Your members, payments and history are kept.',
    contact: 'To sort this out, just reply to this email.',
    activeSubject: (gym) => `${gym} is active again on GymPin`,
    activeLine: (gym) => `${gym} is active again: staff can sign in, and the gym page and member links work as before.`,
    deleteSubject: (gym, date) => `${gym} will be permanently deleted from GymPin on ${date}`,
    deleteLine: (gym, date) => `${gym} is scheduled to be permanently deleted from GymPin on ${date}.`,
    deleteWhat: 'Its members, memberships, payments, photos, posts and history will be erased and cannot be recovered.',
    deleteContact: 'If this is a mistake, reply to this email before that date.',
    button: 'Open GymPin',
  },
  listing: {
    approvedSubject: (gym) => `${gym} is now in the GymPin directory`,
    approvedLine: (gym) => `Good news: GymPin has approved ${gym}. People looking for a gym can now find your page in the directory.`,
    approvedOff: 'Listing is switched off for now: turn on "List my gym in the directory" in your gym settings whenever you are ready.',
    approvedButton: 'See your gym page',
    rejectedSubject: (gym) => `${gym} is not in the GymPin directory yet`,
    rejectedLine: (gym) => `We looked at the page of ${gym} and cannot list it in the directory yet.`,
    rejectedNext: 'Fix the points above, then ask for a new review from "My gym page" in GymPin.',
    hiddenSubject: (gym) => `${gym} has been taken off the GymPin directory`,
    hiddenLine: (gym) => `GymPin has taken the page of ${gym} off the public directory.`,
    hiddenKept: 'Nothing else changes: staff, members and payments work as usual.',
    restoredSubject: (gym) => `${gym} is back in the GymPin directory`,
    restoredLine: (gym) => `The page of ${gym} is in the public directory again.`,
    button: 'Open my gym page',
  },
  event: {
    guests: (n) => ` (you + ${n} guest${n === 1 ? '' : 's'})`,
    subjectWait: (title) => `You're on the waitlist: ${title}`,
    subject: (title) => `You're in: ${title}`,
    headingWait: (title) => `On the waitlist for ${title}`,
    heading: (title) => `See you at ${title}!`,
    lineWait: (first, who) => `Hi ${first}, the event is full for now, so you're on the waitlist${who}. If a place opens up, we'll email you right away.`,
    line: (first, who) => `Hi ${first}, your place is booked${who}.`,
    when: (x) => `When: ${x}`,
    where: (x) => `Where: ${x}`,
    organised: (gym) => `Organised by ${gym}.`,
    cancelButton: "I can't come — cancel",
    pleaseCancel: 'Please cancel if you cannot make it, so someone else can take your place.',
    promotedSubject: (title) => `A place opened up: ${title}`,
    promotedPreheader: (when) => `You're in! ${when}`,
    promotedHeading: (first) => `Good news, ${first} — you're in!`,
    promotedLine: (title) => `A place opened up for ${title}, and it's yours.`,
    cancelledSubject: (title) => `Cancelled: ${title}`,
    cancelledHeading: (title) => `${title} is cancelled`,
    cancelledLine: (first, gym, title, when) => `Hi ${first}, ${gym} had to cancel ${title} (${when}).`,
    reason: (r) => `Reason: ${r}`,
    sorry: 'We are sorry for the change of plans.',
  },
};

const fr: EmailText = {
  there: '',
  buttonFallback: 'Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur :',
  sentBy: (gym) => `Envoyé par ${gym} avec GymPin`,
  footer: 'GymPin · la gestion de salle de sport pour le Rwanda',
  roles: { OWNER: 'propriétaire', ADMIN: 'administrateur', RECEPTIONIST: 'réceptionniste', TRAINER: 'coach' },
  areas: {
    checkin: 'l’entrée à la porte',
    members: 'l’ajout et la modification des membres',
    sales: 'la vente d’abonnements',
    payments: 'l’enregistrement des paiements et remboursements',
    classes: 'les cours et réservations',
    messaging: 'l’envoi de messages et de rappels',
    operations: 'les dépenses, l’équipement et les tâches',
    settings: 'les réglages, agences et employés',
    member_page: 'les paiements des membres depuis leur page',
  },
  verify: {
    subjectNew: 'Bienvenue sur GymPin — confirmez votre e-mail',
    subject: 'Confirmez votre e-mail pour GymPin',
    preheader: 'Un clic pour confirmer votre adresse e-mail.',
    headingNew: (n) => `Bienvenue sur GymPin${n ? `, ${n}` : ''} !`,
    heading: (n) => `Bonjour${n ? ` ${n}` : ''}, confirmez votre e-mail`,
    lineNew: 'Votre salle est prête. Confirmez que c’est bien votre adresse e-mail, pour pouvoir toujours retrouver l’accès à votre compte.',
    line: 'Confirmez que c’est bien votre adresse e-mail, pour pouvoir toujours retrouver l’accès à votre compte.',
    button: 'Confirmer mon e-mail',
    valid: 'Ce lien est valable 24 heures.',
    notYou: 'Si vous n’avez pas créé de compte GymPin, ignorez cet e-mail.',
  },
  reset: {
    subject: 'Réinitialisez votre mot de passe GymPin',
    preheader: 'Choisissez un nouveau mot de passe (lien valable 1 heure).',
    heading: (n) => `Bonjour${n ? ` ${n}` : ''}, réinitialisez votre mot de passe`,
    line: 'Quelqu’un (vous, nous l’espérons) a demandé à réinitialiser le mot de passe de votre compte GymPin. Choisissez-en un nouveau ici :',
    button: 'Choisir un nouveau mot de passe',
    valid: 'Ce lien est valable 1 heure, une seule fois.',
    notYou: 'Si vous n’avez rien demandé, ignorez cet e-mail — votre mot de passe ne change pas.',
  },
  changed: {
    subject: 'Votre mot de passe GymPin a été modifié',
    preheader: 'Votre mot de passe vient d’être modifié.',
    heading: (n) => `Bonjour${n ? ` ${n}` : ''}, votre mot de passe a été modifié`,
    reset: 'Votre mot de passe GymPin a été réinitialisé avec un lien envoyé par e-mail, et tous vos appareils ont été déconnectés.',
    changed: 'Votre mot de passe GymPin a été modifié, et vos autres appareils ont été déconnectés.',
    ifYou: 'Si c’était vous, il n’y a rien à faire.',
    ifNot: 'Si ce n’était pas vous, réinitialisez tout de suite votre mot de passe depuis la page de connexion et prévenez le propriétaire de la salle.',
  },
  invite: {
    subject: (inviter, gym) => `${inviter} vous invite à rejoindre ${gym} sur GymPin`,
    preheader: (gym, role) => `Rejoignez ${gym} en tant que ${role}.`,
    heading: (gym) => `Rejoignez ${gym} sur GymPin`,
    line: (inviter, where, role) => `${inviter ?? 'La salle'} vous invite à travailler à ${where} en tant que ${role}.`,
    hasAccount: 'Vous avez déjà un compte GymPin : ouvrez le lien et connectez-vous avec votre mot de passe pour rejoindre la salle.',
    noAccount: 'Ouvrez le lien pour choisir votre nom et votre mot de passe.',
    button: 'Accepter l’invitation',
    expires: (date) => `L’invitation expire le ${date}.`,
    notExpecting: 'Si vous ne vous y attendiez pas, ignorez cet e-mail.',
  },
  inviteCode: {
    subject: (code) => `${code} est votre code GymPin`,
    preheader: (gym) => `Votre code pour rejoindre ${gym}.`,
    heading: (code) => `Votre code : ${code}`,
    line: (gym) => `Saisissez ce code pour finir de rejoindre ${gym} sur GymPin.`,
    valid: (min) => `Il est valable ${min} minutes.`,
    notYou: 'Si vous n’essayez pas de rejoindre une salle, ignorez cet e-mail — personne ne peut entrer sans ce code.',
  },
  joined: {
    subject: (name, gym, role) => `${name} a rejoint ${gym} en tant que ${role}`,
    preheader: (name, email, role) => `${name} (${email}) a maintenant l’accès ${role}.`,
    heading: (name, gym) => `${name} a rejoint ${gym}`,
    line: (first, name, email, where, role) => `Bonjour${first ? ` ${first}` : ''}, ${name} (${email}) a accepté l’invitation et travaille maintenant à ${where} en tant que ${role}.`,
    notExpected: 'Si vous ne vous y attendiez pas, retirez-lui l’accès tout de suite depuis la page Équipe.',
    button: 'Ouvrir l’équipe',
  },
  trial: {
    subjectToday: (gym) => `Votre essai GymPin pour ${gym} se termine aujourd’hui`,
    subjectDays: (gym, days) => `Votre essai GymPin pour ${gym} se termine dans ${days} jours`,
    preheader: (date) => `L’essai se termine le ${date}.`,
    heading: (first, date) => `Bonjour${first ? ` ${first}` : ''}, votre essai se termine le ${date}`,
    line: (gym, plan) => `${gym} essaie GymPin ${plan}. Pour continuer sans interruption, choisissez une formule et payez la première facture avant la fin de l’essai.`,
    dataSafe: 'Vos membres, paiements et historique restent tels quels.',
    button: 'Choisir une formule',
  },
  invoice: {
    subject: (number, amount, due) => `Facture GymPin ${number} : ${amount} à payer avant le ${due}`,
    preheader: (amount, due) => `${amount} à payer avant le ${due}.`,
    heading: (number, gym) => `Facture ${number} pour ${gym}`,
    line: (desc, amount, due) => `${desc} : ${amount}, à payer avant le ${due}.`,
    howToPay: 'Comment payer :',
    afterPaying: 'Après le paiement, touchez « Nous avons payé » sur la facture et saisissez l’ID de transaction pour que nous puissions le confirmer.',
    button: 'Voir la facture',
  },
  pastDue: {
    subject: (gym, number) => `Paiement en retard pour ${gym} — facture GymPin ${number}`,
    preheaderLater: (date) => `Payez avant le ${date} pour éviter une interruption.`,
    preheader: 'Merci de payer la facture en cours.',
    heading: (number) => `La facture ${number} est en retard`,
    unpaid: (amount, gym) => `${amount} pour ${gym} n’est toujours pas payé.`,
    pausedNow: (list) => `En pause jusqu’au paiement : ${list}.`,
    pauseLater: (date, list) => `À partir du ${date}, seront aussi mis en pause : ${list}. Vos données restent en sécurité.`,
    alreadyPaid: 'Déjà payé ? Touchez « Nous avons payé » sur la facture pour que nous puissions le confirmer.',
    button: 'Payer maintenant',
  },
  suspended: {
    subjectPaused: (gym) => `Certaines fonctions GymPin sont en pause pour ${gym}`,
    subject: (gym) => `La facture GymPin de ${gym} n’est toujours pas payée`,
    preheader: 'Vos données sont en sécurité. Payez pour continuer.',
    headingPaused: 'En pause jusqu’au paiement de la facture',
    heading: 'Votre facture n’est toujours pas payée',
    line: (amount, gym) => `La facture GymPin de ${amount} pour ${gym} n’a pas été payée à temps.`,
    paused: (list) => `En pause pour l’instant : ${list}. Tout le reste fonctionne, et votre équipe voit toujours toutes vos données.`,
    noData: 'Aucune donnée n’est supprimée. Dès que le paiement est confirmé, tout fonctionne à nouveau.',
    button: 'Payer maintenant',
  },
  paid: {
    subject: (amount) => `Paiement reçu — merci (${amount})`,
    preheader: (amount, number) => `${amount} pour la facture ${number}.`,
    heading: 'Paiement reçu',
    line: (amount, gym, number) => `Nous avons reçu ${amount} de ${gym} pour la facture ${number}.`,
    full: 'La facture est payée. Merci !',
    partial: 'Une partie de la facture reste à payer — voir le détail sur la page Facturation.',
    button: 'Facturation',
  },
  rejected: {
    subject: 'Nous n’avons pas pu confirmer votre paiement GymPin',
    heading: 'Paiement non confirmé',
    line: (amount, gym, reason) => `Nous n’avons pas pu confirmer le paiement de ${amount} signalé par ${gym} : ${reason}`,
    check: 'Vérifiez l’ID de transaction et signalez-le à nouveau, ou contactez-nous.',
    button: 'Facturation',
  },
  billingStart: {
    subject: (gym, days) => `Les formules GymPin commencent — ${gym} a ${days} jours gratuits`,
    preheader: (date) => `Gratuit jusqu’au ${date}, puis choisissez une formule.`,
    heading: (first) => `Merci d’utiliser GymPin${first ? `, ${first}` : ''} !`,
    line1: 'GymPin était gratuit pendant l’accès anticipé. Nous lançons maintenant les formules payantes, pour continuer à l’améliorer et à soutenir votre salle.',
    line2: (gym, days, date) => `${gym} garde tout gratuitement pendant encore ${days} jours, jusqu’au ${date}. D’ici là, choisissez la formule qui vous convient — rien ne change pour vos membres, paiements ou historique.`,
    button: 'Voir les formules',
    questions: 'Des questions ? Répondez simplement à cet e-mail.',
  },
  ended: {
    subject: (gym) => `Votre abonnement GymPin pour ${gym} a pris fin`,
    preheader: 'Vos données sont conservées. Choisissez une formule quand vous voulez pour continuer.',
    heading: 'Votre abonnement GymPin a pris fin',
    line1: (gym) => `La facture GymPin de ${gym} est restée impayée : nous avons donc mis fin à l’abonnement et annulé la facture — vous ne devez rien pour elle.`,
    line2: 'Vos membres, paiements et historique sont conservés, et votre équipe peut toujours se connecter pour les voir. Choisissez une formule quand vous voulez pour reprendre là où vous en étiez.',
    button: 'Choisir une formule',
    mistake: 'S’il s’agit d’une erreur, répondez simplement à cet e-mail.',
  },
  gym: {
    word: { SUSPENDED: 'suspendue', DEACTIVATED: 'fermée' },
    warnSubject: (gym, what, date) => `${gym} sera ${what} sur GymPin le ${date}`,
    warnLine: (gym, what, date) => `${gym} sera ${what} sur GymPin le ${date}. À partir de ce moment, l’équipe ne pourra plus se connecter, et la page de la salle et les liens des membres ne fonctionneront plus.`,
    nowSubject: (gym, what) => `${gym} a été ${what} sur GymPin`,
    nowLine: (gym, what) => `${gym} a été ${what} sur GymPin. L’équipe ne peut plus se connecter, et la page de la salle et les liens des membres sont désactivés pour le moment.`,
    reason: (r) => `Raison : ${r}`,
    dataKept: 'Vos membres, paiements et historique sont conservés.',
    contact: 'Pour régler la situation, répondez simplement à cet e-mail.',
    activeSubject: (gym) => `${gym} est de nouveau active sur GymPin`,
    activeLine: (gym) => `${gym} est de nouveau active : l’équipe peut se connecter, et la page de la salle et les liens des membres fonctionnent comme avant.`,
    deleteSubject: (gym, date) => `${gym} sera définitivement supprimée de GymPin le ${date}`,
    deleteLine: (gym, date) => `La suppression définitive de ${gym} de GymPin est prévue le ${date}.`,
    deleteWhat: 'Ses membres, abonnements, paiements, photos, publications et historique seront effacés et ne pourront pas être récupérés.',
    deleteContact: 'S’il s’agit d’une erreur, répondez à cet e-mail avant cette date.',
    button: 'Ouvrir GymPin',
  },
  listing: {
    approvedSubject: (gym) => `${gym} figure maintenant dans l’annuaire GymPin`,
    approvedLine: (gym) => `Bonne nouvelle : GymPin a approuvé ${gym}. Les personnes qui cherchent une salle peuvent désormais trouver votre page dans l’annuaire.`,
    approvedOff: 'L’affichage dans l’annuaire est désactivé pour le moment : activez-le dans les paramètres de votre salle quand vous serez prêt.',
    approvedButton: 'Voir la page de la salle',
    rejectedSubject: (gym) => `${gym} ne figure pas encore dans l’annuaire GymPin`,
    rejectedLine: (gym) => `Nous avons examiné la page de ${gym} et ne pouvons pas encore l’afficher dans l’annuaire.`,
    rejectedNext: 'Corrigez les points ci-dessus, puis demandez un nouvel examen depuis « Ma page de salle » dans GymPin.',
    hiddenSubject: (gym) => `${gym} a été retirée de l’annuaire GymPin`,
    hiddenLine: (gym) => `GymPin a retiré la page de ${gym} de l’annuaire public.`,
    hiddenKept: 'Rien d’autre ne change : l’équipe, les membres et les paiements fonctionnent comme d’habitude.',
    restoredSubject: (gym) => `${gym} est de retour dans l’annuaire GymPin`,
    restoredLine: (gym) => `La page de ${gym} figure de nouveau dans l’annuaire public.`,
    button: 'Ouvrir ma page de salle',
  },
  event: {
    guests: (n) => ` (vous + ${n} invité${n === 1 ? '' : 's'})`,
    subjectWait: (title) => `Vous êtes sur liste d’attente : ${title}`,
    subject: (title) => `C’est réservé : ${title}`,
    headingWait: (title) => `Sur liste d’attente pour ${title}`,
    heading: (title) => `À bientôt à ${title} !`,
    lineWait: (first, who) =>
      `Bonjour${first ? ` ${first}` : ''}, l’événement est complet pour le moment, vous êtes donc sur liste d’attente${who}. Si une place se libère, nous vous écrirons tout de suite.`,
    line: (first, who) => `Bonjour${first ? ` ${first}` : ''}, votre place est réservée${who}.`,
    when: (x) => `Quand : ${x}`,
    where: (x) => `Où : ${x}`,
    organised: (gym) => `Organisé par ${gym}.`,
    cancelButton: 'Je ne peux pas venir — annuler',
    pleaseCancel: 'Merci d’annuler si vous ne pouvez pas venir, pour laisser la place à quelqu’un d’autre.',
    promotedSubject: (title) => `Une place s’est libérée : ${title}`,
    promotedPreheader: (when) => `C’est réservé ! ${when}`,
    promotedHeading: (first) => `Bonne nouvelle${first ? `, ${first}` : ''} — c’est réservé !`,
    promotedLine: (title) => `Une place s’est libérée pour ${title}, et elle est pour vous.`,
    cancelledSubject: (title) => `Annulé : ${title}`,
    cancelledHeading: (title) => `${title} est annulé`,
    cancelledLine: (first, gym, title, when) => `Bonjour${first ? ` ${first}` : ''}, ${gym} a dû annuler ${title} (${when}).`,
    reason: (r) => `Raison : ${r}`,
    sorry: 'Nous sommes désolés pour ce changement.',
  },
};

// Draft — needs a native Kinyarwanda speaker's review.
const rw: EmailText = {
  there: '',
  buttonFallback: 'Niba buto idakora, koporora iyi link uyishyire muri browser yawe:',
  sentBy: (gym) => `Byoherejwe na ${gym} binyuze kuri GymPin`,
  footer: 'GymPin · gucunga siporo mu Rwanda',
  roles: { OWNER: 'nyir’inzu ya siporo', ADMIN: 'umuyobozi', RECEPTIONIST: 'umwakira-bashyitsi', TRAINER: 'umutoza' },
  areas: {
    checkin: 'kwinjira ku muryango',
    members: 'kongeramo no guhindura abanyamuryango',
    sales: 'kugurisha abonema',
    payments: 'kwandika ubwishyu n’ibisubizwa',
    classes: 'amasomo no kwiyandikisha',
    messaging: 'kohereza ubutumwa n’ibibutsa',
    operations: 'amafaranga yasohotse, ibikoresho n’imirimo',
    settings: 'igenamiterere, amashami n’abakozi',
    member_page: 'abanyamuryango bishyura banyuze ku rupapuro rwabo',
  },
  verify: {
    subjectNew: 'Murakaza neza kuri GymPin — emeza imeri yawe',
    subject: 'Emeza imeri yawe ya GymPin',
    preheader: 'Kanda rimwe wemeze aderesi ya imeri yawe.',
    headingNew: (n) => `Murakaza neza kuri GymPin${n ? `, ${n}` : ''}!`,
    heading: (n) => `Muraho${n ? ` ${n}` : ''}, emeza imeri yawe`,
    lineNew: 'Inzu yawe ya siporo yateguwe. Emeza ko iyi ari imeri yawe, kugira ngo uzahore ushobora kugaruka kuri konti yawe.',
    line: 'Emeza ko iyi ari imeri yawe, kugira ngo uzahore ushobora kugaruka kuri konti yawe.',
    button: 'Emeza imeri yanjye',
    valid: 'Iyi link imara amasaha 24.',
    notYou: 'Niba utarafunguye konti ya GymPin, wirengagize iyi imeri.',
  },
  reset: {
    subject: 'Hindura ijambo ry’ibanga rya GymPin',
    preheader: 'Hitamo ijambo ry’ibanga rishya (link imara isaha 1).',
    heading: (n) => `Muraho${n ? ` ${n}` : ''}, hindura ijambo ry’ibanga`,
    line: 'Hari usabye guhindura ijambo ry’ibanga rya konti yawe ya GymPin (twizera ko ari wowe). Hitamo irindi hano:',
    button: 'Hitamo ijambo ry’ibanga rishya',
    valid: 'Iyi link imara isaha 1, kandi ikoreshwa rimwe gusa.',
    notYou: 'Niba atari wowe wabisabye, wirengagize iyi imeri — ijambo ry’ibanga ryawe ntirihinduka.',
  },
  changed: {
    subject: 'Ijambo ry’ibanga rya GymPin ryahinduwe',
    preheader: 'Ijambo ry’ibanga ryawe rimaze guhindurwa.',
    heading: (n) => `Muraho${n ? ` ${n}` : ''}, ijambo ry’ibanga ryawe ryahinduwe`,
    reset: 'Ijambo ry’ibanga rya GymPin ryahinduwe hakoreshejwe link yoherejwe kuri imeri, kandi ibikoresho byawe byose byasohowe.',
    changed: 'Ijambo ry’ibanga rya GymPin ryahinduwe, kandi ibindi bikoresho byawe byasohowe.',
    ifYou: 'Niba ari wowe, nta kindi ukeneye gukora.',
    ifNot: 'Niba atari wowe, hindura ijambo ry’ibanga ako kanya uhereye ku rupapuro rwo kwinjira, kandi ubimenyeshe nyir’inzu ya siporo.',
  },
  invite: {
    subject: (inviter, gym) => `${inviter} agutumiye muri ${gym} kuri GymPin`,
    preheader: (gym, role) => `Injira muri ${gym} nka ${role}.`,
    heading: (gym) => `Injira muri ${gym} kuri GymPin`,
    line: (inviter, where, role) => `${inviter ?? 'Inzu ya siporo'} agutumiye gukora muri ${where} nka ${role}.`,
    hasAccount: 'Usanzwe ufite konti ya GymPin: fungura link, winjire ukoresheje ijambo ry’ibanga ryawe.',
    noAccount: 'Fungura link wandike izina ryawe n’ijambo ry’ibanga.',
    button: 'Emera ubutumire',
    expires: (date) => `Ubutumire burangira ku wa ${date}.`,
    notExpecting: 'Niba utari ubyiteze, wirengagize iyi imeri.',
  },
  inviteCode: {
    subject: (code) => `${code} ni kode yawe ya GymPin`,
    preheader: (gym) => `Kode yawe yo kwinjira muri ${gym}.`,
    heading: (code) => `Kode yawe: ${code}`,
    line: (gym) => `Andika iyi kode kugira ngo urangize kwinjira muri ${gym} kuri GymPin.`,
    valid: (min) => `Imara iminota ${min}.`,
    notYou: 'Niba utagerageje kwinjira mu nzu ya siporo, wirengagize iyi imeri — nta muntu ushobora kwinjira adafite iyi kode.',
  },
  joined: {
    subject: (name, gym, role) => `${name} yinjiye muri ${gym} nka ${role}`,
    preheader: (name, email, role) => `${name} (${email}) ubu afite uburenganzira bwa ${role}.`,
    heading: (name, gym) => `${name} yinjiye muri ${gym}`,
    line: (first, name, email, where, role) => `Muraho${first ? ` ${first}` : ''}, ${name} (${email}) yemeye ubutumire, ubu akora muri ${where} nka ${role}.`,
    notExpected: 'Niba utari ubyiteze, mukureho uburenganzira ako kanya ku rupapuro rw’abakozi.',
    button: 'Fungura abakozi',
  },
  trial: {
    subjectToday: (gym) => `Igerageza rya GymPin rya ${gym} rirarangira uyu munsi`,
    subjectDays: (gym, days) => `Igerageza rya GymPin rya ${gym} rirarangira mu minsi ${days}`,
    preheader: (date) => `Igerageza rirangira ku wa ${date}.`,
    heading: (first, date) => `Muraho${first ? ` ${first}` : ''}, igerageza ryawe rirangira ku wa ${date}`,
    line: (gym, plan) => `${gym} irimo kugerageza GymPin ${plan}. Kugira ngo mukomeze gukora nta guhagarara, hitamo ifatabuguzi wishyure fagitire ya mbere mbere y’uko igerageza rirangira.`,
    dataSafe: 'Abanyamuryango, ubwishyu n’amateka yanyu biguma uko biri.',
    button: 'Hitamo ifatabuguzi',
  },
  invoice: {
    subject: (number, amount, due) => `Fagitire ya GymPin ${number}: ${amount} bitarenze ${due}`,
    preheader: (amount, due) => `${amount} bitarenze ku wa ${due}.`,
    heading: (number, gym) => `Fagitire ${number} ya ${gym}`,
    line: (desc, amount, due) => `${desc}: ${amount}, bitarenze ku wa ${due}.`,
    howToPay: 'Uko wishyura:',
    afterPaying: 'Numara kwishyura, kanda "Twishyuye" kuri fagitire wandike nimero y’igikorwa (transaction ID) kugira ngo tubyemeze.',
    button: 'Reba fagitire',
  },
  pastDue: {
    subject: (gym, number) => `Ubwishyu bwa ${gym} bwatinze — fagitire ya GymPin ${number}`,
    preheaderLater: (date) => `Ishyura mbere ya ${date} kugira ngo serivisi zidahagarara.`,
    preheader: 'Turabasaba kwishyura fagitire itarishyurwa.',
    heading: (number) => `Fagitire ${number} yararenze igihe`,
    unpaid: (amount, gym) => `${amount} ya ${gym} ntiriishyurwa.`,
    pausedNow: (list) => `Byahagaritswe kugeza wishyuye: ${list}.`,
    pauseLater: (date, list) => `Guhera ku wa ${date}, ibi na byo bizahagarikwa: ${list}. Amakuru yanyu aguma afite umutekano.`,
    alreadyPaid: 'Mwamaze kwishyura? Kanda "Twishyuye" kuri fagitire kugira ngo tubyemeze.',
    button: 'Ishyura ubu',
  },
  suspended: {
    subjectPaused: (gym) => `Zimwe muri serivisi za GymPin zahagaritswe kuri ${gym}`,
    subject: (gym) => `Fagitire ya GymPin ya ${gym} ntiriishyurwa`,
    preheader: 'Amakuru yanyu afite umutekano. Ishyura ukomeze.',
    headingPaused: 'Byahagaritswe kugeza fagitire yishyuwe',
    heading: 'Fagitire yanyu ntiriishyurwa',
    line: (amount, gym) => `Fagitire ya GymPin ya ${amount} ya ${gym} ntiyishyuwe ku gihe.`,
    paused: (list) => `Byahagaritswe ubu: ${list}. Ibindi byose birakora, kandi abakozi banyu baracyabona amakuru yose.`,
    noData: 'Nta makuru asibwa. Ubwishyu nibumara kwemezwa, byose birongera gukora.',
    button: 'Ishyura ubu',
  },
  paid: {
    subject: (amount) => `Ubwishyu bwakiriwe — murakoze (${amount})`,
    preheader: (amount, number) => `${amount} ya fagitire ${number}.`,
    heading: 'Ubwishyu bwakiriwe',
    line: (amount, gym, number) => `Twakiriye ${amount} ya ${gym} kuri fagitire ${number}.`,
    full: 'Fagitire yishyuwe yose. Murakoze!',
    partial: 'Igice cya fagitire ntikirishyurwa — reba ibisobanuro ku rupapuro rw’ubwishyu.',
    button: 'Ubwishyu',
  },
  rejected: {
    subject: 'Ntitwashoboye kwemeza ubwishyu bwanyu bwa GymPin',
    heading: 'Ubwishyu ntibwemejwe',
    line: (amount, gym, reason) => `Ntitwashoboye kwemeza ubwishyu bwa ${amount} bwatanzwe na ${gym}: ${reason}`,
    check: 'Reba nimero y’igikorwa (transaction ID) wongere uyohereze, cyangwa utwandikire.',
    button: 'Ubwishyu',
  },
  billingStart: {
    subject: (gym, days) => `Amafatabuguzi ya GymPin aratangiye — ${gym} ifite iminsi ${days} y’ubuntu`,
    preheader: (date) => `Ubuntu kugeza ku wa ${date}, hanyuma muhitemo ifatabuguzi.`,
    heading: (first) => `Murakoze gukoresha GymPin${first ? `, ${first}` : ''}!`,
    line1: 'GymPin yari ubuntu mu gihe cy’igerageza rya mbere. Ubu dutangiye amafatabuguzi yishyurwa, kugira ngo dukomeze kuyinoza no gufasha inzu yanyu ya siporo.',
    line2: (gym, days, date) => `${gym} ikomeza gukoresha byose ku buntu mu minsi ${days}, kugeza ku wa ${date}. Mbere y’icyo gihe, muhitemo ifatabuguzi ribabereye — nta gihinduka ku banyamuryango, ubwishyu cyangwa amateka.`,
    button: 'Reba amafatabuguzi',
    questions: 'Mufite ibibazo? Subiza iyi imeri.',
  },
  ended: {
    subject: (gym) => `Ifatabuguzi rya GymPin rya ${gym} ryarangiye`,
    preheader: 'Amakuru yanyu arabitswe. Mushobora guhitamo ifatabuguzi igihe icyo ari cyo cyose.',
    heading: 'Ifatabuguzi rya GymPin ryarangiye',
    line1: (gym) => `Fagitire ya GymPin ya ${gym} ntiyishyuwe, bityo twahagaritse ifatabuguzi kandi dusiba iyo fagitire — ntacyo mubereyemo kuri yo.`,
    line2: 'Abanyamuryango, ubwishyu n’amateka yanyu birabitswe, kandi abakozi banyu bashobora kwinjira bakabibona. Muhitemo ifatabuguzi igihe icyo ari cyo cyose mukomereze aho mwari mugeze.',
    button: 'Hitamo ifatabuguzi',
    mistake: 'Niba ari ikosa, subiza iyi imeri.',
  },
  gym: {
    word: { SUSPENDED: 'ihagarikwa by’agateganyo', DEACTIVATED: 'ifungwa' },
    warnSubject: (gym, what, date) => `${gym} izakorerwa ${what} kuri GymPin ku wa ${date}`,
    warnLine: (gym, what, date) => `${gym} izakorerwa ${what} kuri GymPin ku wa ${date}. Guhera icyo gihe abakozi ntibazashobora kwinjira, kandi urupapuro rw’inzu ya siporo n’amalink y’abanyamuryango ntibizakora.`,
    nowSubject: (gym, what) => `${gym} yakorewe ${what} kuri GymPin`,
    nowLine: (gym, what) => `${gym} yakorewe ${what} kuri GymPin. Abakozi ntibashobora kwinjira, kandi urupapuro rw’inzu ya siporo n’amalink y’abanyamuryango byahagaritswe ubu.`,
    reason: (r) => `Impamvu: ${r}`,
    dataKept: 'Abanyamuryango, ubwishyu n’amateka yanyu birabitswe.',
    contact: 'Kugira ngo bikemuke, subiza iyi imeri.',
    activeSubject: (gym) => `${gym} yongeye gukora kuri GymPin`,
    activeLine: (gym) => `${gym} yongeye gukora: abakozi bashobora kwinjira, kandi urupapuro rw’inzu ya siporo n’amalink y’abanyamuryango birakora nka mbere.`,
    deleteSubject: (gym, date) => `${gym} izasibwa burundu kuri GymPin ku wa ${date}`,
    deleteLine: (gym, date) => `${gym} iteganyijwe gusibwa burundu kuri GymPin ku wa ${date}.`,
    deleteWhat: 'Abanyamuryango, abonema, ubwishyu, amafoto, inkuru n’amateka byayo bizasibwa kandi ntibizagarurwa.',
    deleteContact: 'Niba ari ikosa, subiza iyi imeri mbere y’iyo tariki.',
    button: 'Fungura GymPin',
  },
  listing: {
    approvedSubject: (gym) => `${gym} ubu iri ku rutonde rwa GymPin`,
    approvedLine: (gym) => `Inkuru nziza: GymPin yemeje ${gym}. Abantu bashaka inzu ya siporo ubu bashobora kubona urupapuro rwanyu ku rutonde.`,
    approvedOff: 'Kugaragara ku rutonde birafunze ubu: mubifungure mu igenamiterere ry’inzu ya siporo igihe mwiteguye.',
    approvedButton: 'Reba urupapuro rw’inzu ya siporo',
    rejectedSubject: (gym) => `${gym} ntiragaragara ku rutonde rwa GymPin`,
    rejectedLine: (gym) => `Twarebye urupapuro rwa ${gym}, ariko ntirurashyirwa ku rutonde.`,
    rejectedNext: 'Mukosore ibivuzwe haruguru, hanyuma musabe kongera gusuzumwa muri "Urupapuro rw’inzu yanjye" kuri GymPin.',
    hiddenSubject: (gym) => `${gym} yakuwe ku rutonde rwa GymPin`,
    hiddenLine: (gym) => `GymPin yakuye urupapuro rwa ${gym} ku rutonde rusange.`,
    hiddenKept: 'Nta kindi gihindutse: abakozi, abanyamuryango n’ubwishyu birakora nk’uko bisanzwe.',
    restoredSubject: (gym) => `${gym} yagarutse ku rutonde rwa GymPin`,
    restoredLine: (gym) => `Urupapuro rwa ${gym} rwongeye kugaragara ku rutonde rusange.`,
    button: 'Fungura urupapuro rw’inzu yanjye',
  },
  event: {
    guests: (n) => ` (wowe + abashyitsi ${n})`,
    subjectWait: (title) => `Uri ku rutonde rw’abategereje: ${title}`,
    subject: (title) => `Wiyandikishije: ${title}`,
    headingWait: (title) => `Ku rutonde rw’abategereje rwa ${title}`,
    heading: (title) => `Tuzabonana muri ${title}!`,
    lineWait: (first, who) => `Muraho${first ? ` ${first}` : ''}, ubu igikorwa cyuzuye, bityo uri ku rutonde rw’abategereje${who}. Umwanya nubonekamo, turakwandikira ako kanya.`,
    line: (first, who) => `Muraho${first ? ` ${first}` : ''}, umwanya wawe urafashwe${who}.`,
    when: (x) => `Ryari: ${x}`,
    where: (x) => `Hehe: ${x}`,
    organised: (gym) => `Bitegurwa na ${gym}.`,
    cancelButton: 'Sinshobora kuza — hagarika',
    pleaseCancel: 'Niba utazashobora kuza, hagarika kugira ngo undi muntu abone umwanya.',
    promotedSubject: (title) => `Umwanya wabonetse: ${title}`,
    promotedPreheader: (when) => `Wiyandikishije! ${when}`,
    promotedHeading: (first) => `Inkuru nziza${first ? `, ${first}` : ''} — wabonye umwanya!`,
    promotedLine: (title) => `Umwanya wabonetse muri ${title}, kandi ni uwawe.`,
    cancelledSubject: (title) => `Byahagaritswe: ${title}`,
    cancelledHeading: (title) => `${title} cyahagaritswe`,
    cancelledLine: (first, gym, title, when) => `Muraho${first ? ` ${first}` : ''}, ${gym} yahagaritse ${title} (${when}).`,
    reason: (r) => `Impamvu: ${r}`,
    sorry: 'Tubabajwe n’iri hinduka.',
  },
};

// Draft — needs a native Swahili speaker's review.
const sw: EmailText = {
  there: '',
  buttonFallback: 'Kitufe kisipofanya kazi, nakili kiungo hiki kwenye kivinjari chako:',
  sentBy: (gym) => `Imetumwa na ${gym} kupitia GymPin`,
  footer: 'GymPin · usimamizi wa gym kwa Rwanda',
  roles: { OWNER: 'mmiliki', ADMIN: 'msimamizi', RECEPTIONIST: 'mpokezi', TRAINER: 'mkufunzi' },
  areas: {
    checkin: 'kuingia mlangoni',
    members: 'kuongeza na kuhariri wanachama',
    sales: 'kuuza uanachama',
    payments: 'kurekodi malipo na marejesho',
    classes: 'madarasa na uhifadhi',
    messaging: 'kutuma ujumbe na vikumbusho',
    operations: 'gharama, vifaa na kazi',
    settings: 'mipangilio, matawi na wafanyakazi',
    member_page: 'wanachama kulipa kupitia ukurasa wao',
  },
  verify: {
    subjectNew: 'Karibu GymPin — thibitisha barua pepe yako',
    subject: 'Thibitisha barua pepe yako ya GymPin',
    preheader: 'Bofya mara moja kuthibitisha barua pepe yako.',
    headingNew: (n) => `Karibu GymPin${n ? `, ${n}` : ''}!`,
    heading: (n) => `Habari${n ? ` ${n}` : ''}, thibitisha barua pepe yako`,
    lineNew: 'Gym yako iko tayari. Tafadhali thibitisha kuwa hii ni barua pepe yako, ili uweze kurudi kwenye akaunti yako wakati wowote.',
    line: 'Tafadhali thibitisha kuwa hii ni barua pepe yako, ili uweze kurudi kwenye akaunti yako wakati wowote.',
    button: 'Thibitisha barua pepe yangu',
    valid: 'Kiungo hiki kinafanya kazi kwa saa 24.',
    notYou: 'Kama hukufungua akaunti ya GymPin, puuza barua pepe hii.',
  },
  reset: {
    subject: 'Badilisha nenosiri lako la GymPin',
    preheader: 'Chagua nenosiri jipya (kiungo kinafanya kazi kwa saa 1).',
    heading: (n) => `Habari${n ? ` ${n}` : ''}, badilisha nenosiri lako`,
    line: 'Mtu (tunatumaini ni wewe) ameomba kubadilisha nenosiri la akaunti yako ya GymPin. Chagua jipya hapa:',
    button: 'Chagua nenosiri jipya',
    valid: 'Kiungo hiki kinafanya kazi kwa saa 1, na mara moja tu.',
    notYou: 'Kama hukuomba hili, puuza barua pepe hii — nenosiri lako halibadiliki.',
  },
  changed: {
    subject: 'Nenosiri lako la GymPin limebadilishwa',
    preheader: 'Nenosiri lako limebadilishwa sasa hivi.',
    heading: (n) => `Habari${n ? ` ${n}` : ''}, nenosiri lako limebadilishwa`,
    reset: 'Nenosiri lako la GymPin limebadilishwa kwa kiungo kilichotumwa kwa barua pepe, na vifaa vyako vyote vimetolewa.',
    changed: 'Nenosiri lako la GymPin limebadilishwa, na vifaa vyako vingine vimetolewa.',
    ifYou: 'Kama ni wewe, hakuna cha kufanya.',
    ifNot: 'Kama si wewe, badilisha nenosiri lako mara moja kwenye ukurasa wa kuingia na umjulishe mmiliki wa gym.',
  },
  invite: {
    subject: (inviter, gym) => `${inviter} amekualika ${gym} kwenye GymPin`,
    preheader: (gym, role) => `Jiunge na ${gym} kama ${role}.`,
    heading: (gym) => `Jiunge na ${gym} kwenye GymPin`,
    line: (inviter, where, role) => `${inviter ?? 'Gym'} amekualika kufanya kazi ${where} kama ${role}.`,
    hasAccount: 'Tayari una akaunti ya GymPin: fungua kiungo na uingie kwa nenosiri lako ili ujiunge.',
    noAccount: 'Fungua kiungo uweke jina lako na nenosiri.',
    button: 'Kubali mwaliko',
    expires: (date) => `Mwaliko unaisha tarehe ${date}.`,
    notExpecting: 'Kama hukutarajia hili, puuza barua pepe hii.',
  },
  inviteCode: {
    subject: (code) => `${code} ni msimbo wako wa GymPin`,
    preheader: (gym) => `Msimbo wako wa kujiunga na ${gym}.`,
    heading: (code) => `Msimbo wako: ${code}`,
    line: (gym) => `Weka msimbo huu ili umalize kujiunga na ${gym} kwenye GymPin.`,
    valid: (min) => `Unafanya kazi kwa dakika ${min}.`,
    notYou: 'Kama hukujaribu kujiunga na gym, puuza barua pepe hii — hakuna anayeweza kujiunga bila msimbo huu.',
  },
  joined: {
    subject: (name, gym, role) => `${name} amejiunga na ${gym} kama ${role}`,
    preheader: (name, email, role) => `${name} (${email}) sasa ana ruhusa ya ${role}.`,
    heading: (name, gym) => `${name} amejiunga na ${gym}`,
    line: (first, name, email, where, role) => `Habari${first ? ` ${first}` : ''}, ${name} (${email}) amekubali mwaliko na sasa anafanya kazi ${where} kama ${role}.`,
    notExpected: 'Kama hukutarajia hili, ondoa ruhusa yake mara moja kwenye ukurasa wa wafanyakazi.',
    button: 'Fungua wafanyakazi',
  },
  trial: {
    subjectToday: (gym) => `Majaribio ya GymPin ya ${gym} yanaisha leo`,
    subjectDays: (gym, days) => `Majaribio ya GymPin ya ${gym} yanaisha baada ya siku ${days}`,
    preheader: (date) => `Majaribio yanaisha tarehe ${date}.`,
    heading: (first, date) => `Habari${first ? ` ${first}` : ''}, majaribio yako yanaisha tarehe ${date}`,
    line: (gym, plan) => `${gym} inajaribu GymPin ${plan}. Ili kuendelea bila kukatizwa, chagua mpango na ulipe ankara ya kwanza kabla majaribio hayajaisha.`,
    dataSafe: 'Wanachama, malipo na historia yako vinabaki kama vilivyo.',
    button: 'Chagua mpango',
  },
  invoice: {
    subject: (number, amount, due) => `Ankara ya GymPin ${number}: ${amount} kabla ya ${due}`,
    preheader: (amount, due) => `${amount} kabla ya tarehe ${due}.`,
    heading: (number, gym) => `Ankara ${number} ya ${gym}`,
    line: (desc, amount, due) => `${desc}: ${amount}, kabla ya tarehe ${due}.`,
    howToPay: 'Jinsi ya kulipa:',
    afterPaying: 'Baada ya kulipa, gusa "Tumelipa" kwenye ankara na uweke nambari ya muamala ili tuweze kuithibitisha.',
    button: 'Tazama ankara',
  },
  pastDue: {
    subject: (gym, number) => `Malipo ya ${gym} yamechelewa — ankara ya GymPin ${number}`,
    preheaderLater: (date) => `Lipa kabla ya ${date} ili kuepuka kukatizwa.`,
    preheader: 'Tafadhali lipa ankara iliyo wazi.',
    heading: (number) => `Ankara ${number} imechelewa`,
    unpaid: (amount, gym) => `${amount} ya ${gym} bado haijalipwa.`,
    pausedNow: (list) => `Imesimamishwa hadi ilipwe: ${list}.`,
    pauseLater: (date, list) => `Kuanzia tarehe ${date}, hivi pia vitasimamishwa: ${list}. Data yako inabaki salama.`,
    alreadyPaid: 'Umeshalipa? Gusa "Tumelipa" kwenye ankara ili tuweze kuithibitisha.',
    button: 'Lipa sasa',
  },
  suspended: {
    subjectPaused: (gym) => `Baadhi ya huduma za GymPin zimesimamishwa kwa ${gym}`,
    subject: (gym) => `Ankara ya GymPin ya ${gym} bado haijalipwa`,
    preheader: 'Data yako iko salama. Lipa ili kuendelea.',
    headingPaused: 'Imesimamishwa hadi ankara ilipwe',
    heading: 'Ankara yako bado haijalipwa',
    line: (amount, gym) => `Ankara ya GymPin ya ${amount} ya ${gym} haikulipwa kwa wakati.`,
    paused: (list) => `Imesimamishwa kwa sasa: ${list}. Kila kitu kingine kinaendelea kufanya kazi, na wafanyakazi wako bado wanaona data yako yote.`,
    noData: 'Hakuna data inayofutwa. Mara malipo yanapothibitishwa, kila kitu kinafanya kazi tena.',
    button: 'Lipa sasa',
  },
  paid: {
    subject: (amount) => `Malipo yamepokelewa — asante (${amount})`,
    preheader: (amount, number) => `${amount} kwa ankara ${number}.`,
    heading: 'Malipo yamepokelewa',
    line: (amount, gym, number) => `Tumepokea ${amount} kutoka ${gym} kwa ankara ${number}.`,
    full: 'Ankara imelipwa. Asante!',
    partial: 'Sehemu ya ankara bado iko wazi — tazama maelezo kwenye ukurasa wa malipo.',
    button: 'Malipo',
  },
  rejected: {
    subject: 'Hatukuweza kuthibitisha malipo yako ya GymPin',
    heading: 'Malipo hayajathibitishwa',
    line: (amount, gym, reason) => `Hatukuweza kuthibitisha malipo ya ${amount} yaliyoripotiwa na ${gym}: ${reason}`,
    check: 'Tafadhali angalia nambari ya muamala na uiripoti tena, au wasiliana nasi.',
    button: 'Malipo',
  },
  billingStart: {
    subject: (gym, days) => `Mipango ya GymPin inaanza — ${gym} ina siku ${days} za bure`,
    preheader: (date) => `Bure hadi ${date}, kisha chagua mpango.`,
    heading: (first) => `Asante kwa kutumia GymPin${first ? `, ${first}` : ''}!`,
    line1: 'GymPin imekuwa bure wakati wa majaribio ya mapema. Sasa tunaanza mipango ya kulipia, ili tuendelee kuiboresha na kusaidia gym yako.',
    line2: (gym, days, date) => `${gym} inaendelea kutumia kila kitu bure kwa siku ${days} zaidi, hadi ${date}. Kabla ya hapo, chagua mpango unaokufaa — hakuna kinachobadilika kwa wanachama, malipo au historia yako.`,
    button: 'Tazama mipango',
    questions: 'Una maswali? Jibu barua pepe hii tu.',
  },
  ended: {
    subject: (gym) => `Usajili wako wa GymPin kwa ${gym} umeisha`,
    preheader: 'Data yako imehifadhiwa. Chagua mpango wakati wowote ili kuendelea.',
    heading: 'Usajili wako wa GymPin umeisha',
    line1: (gym) => `Ankara ya GymPin ya ${gym} haikulipwa, kwa hiyo tumesitisha usajili na kufuta ankara hiyo — hudaiwi chochote kwa ajili yake.`,
    line2: 'Wanachama, malipo na historia yako vimehifadhiwa, na wafanyakazi wako bado wanaweza kuingia kuviona. Chagua mpango wakati wowote ili kuendelea ulipoishia.',
    button: 'Chagua mpango',
    mistake: 'Kama ni kosa, jibu barua pepe hii tu.',
  },
  gym: {
    word: { SUSPENDED: 'kusimamishwa', DEACTIVATED: 'kufungwa' },
    warnSubject: (gym, what, date) => `${gym} itakabiliwa na ${what} kwenye GymPin tarehe ${date}`,
    warnLine: (gym, what, date) => `${gym} itakabiliwa na ${what} kwenye GymPin tarehe ${date}. Kuanzia hapo wafanyakazi hawataweza kuingia, na ukurasa wa gym na viungo vya wanachama havitafanya kazi.`,
    nowSubject: (gym, what) => `${gym} imekabiliwa na ${what} kwenye GymPin`,
    nowLine: (gym, what) => `${gym} imekabiliwa na ${what} kwenye GymPin. Wafanyakazi hawawezi kuingia, na ukurasa wa gym na viungo vya wanachama vimezimwa kwa sasa.`,
    reason: (r) => `Sababu: ${r}`,
    dataKept: 'Wanachama, malipo na historia yako vimehifadhiwa.',
    contact: 'Ili kutatua hili, jibu barua pepe hii tu.',
    activeSubject: (gym) => `${gym} inafanya kazi tena kwenye GymPin`,
    activeLine: (gym) => `${gym} inafanya kazi tena: wafanyakazi wanaweza kuingia, na ukurasa wa gym na viungo vya wanachama vinafanya kazi kama awali.`,
    deleteSubject: (gym, date) => `${gym} itafutwa kabisa kwenye GymPin tarehe ${date}`,
    deleteLine: (gym, date) => `${gym} imepangwa kufutwa kabisa kwenye GymPin tarehe ${date}.`,
    deleteWhat: 'Wanachama, uanachama, malipo, picha, machapisho na historia yake vitafutwa na haviwezi kurejeshwa.',
    deleteContact: 'Kama ni kosa, jibu barua pepe hii kabla ya tarehe hiyo.',
    button: 'Fungua GymPin',
  },
  listing: {
    approvedSubject: (gym) => `${gym} sasa iko kwenye orodha ya GymPin`,
    approvedLine: (gym) => `Habari njema: GymPin imeidhinisha ${gym}. Watu wanaotafuta gym sasa wanaweza kupata ukurasa wako kwenye orodha.`,
    approvedOff: 'Kuonekana kwenye orodha kumezimwa kwa sasa: kuwashe kwenye mipangilio ya gym yako ukiwa tayari.',
    approvedButton: 'Tazama ukurasa wa gym',
    rejectedSubject: (gym) => `${gym} bado haipo kwenye orodha ya GymPin`,
    rejectedLine: (gym) => `Tumeangalia ukurasa wa ${gym} na bado hatuwezi kuuweka kwenye orodha.`,
    rejectedNext: 'Rekebisha mambo yaliyotajwa hapo juu, kisha omba ukaguzi mpya kutoka "Ukurasa wa gym yangu" kwenye GymPin.',
    hiddenSubject: (gym) => `${gym} imeondolewa kwenye orodha ya GymPin`,
    hiddenLine: (gym) => `GymPin imeondoa ukurasa wa ${gym} kwenye orodha ya umma.`,
    hiddenKept: 'Hakuna kingine kinachobadilika: wafanyakazi, wanachama na malipo vinafanya kazi kama kawaida.',
    restoredSubject: (gym) => `${gym} imerudi kwenye orodha ya GymPin`,
    restoredLine: (gym) => `Ukurasa wa ${gym} uko tena kwenye orodha ya umma.`,
    button: 'Fungua ukurasa wa gym yangu',
  },
  event: {
    guests: (n) => ` (wewe + wageni ${n})`,
    subjectWait: (title) => `Uko kwenye orodha ya kusubiri: ${title}`,
    subject: (title) => `Umesajiliwa: ${title}`,
    headingWait: (title) => `Kwenye orodha ya kusubiri ya ${title}`,
    heading: (title) => `Tuonane kwenye ${title}!`,
    lineWait: (first, who) => `Habari${first ? ` ${first}` : ''}, tukio limejaa kwa sasa, kwa hiyo uko kwenye orodha ya kusubiri${who}. Nafasi ikipatikana, tutakutumia barua pepe mara moja.`,
    line: (first, who) => `Habari${first ? ` ${first}` : ''}, nafasi yako imehifadhiwa${who}.`,
    when: (x) => `Lini: ${x}`,
    where: (x) => `Wapi: ${x}`,
    organised: (gym) => `Limeandaliwa na ${gym}.`,
    cancelButton: 'Siwezi kuja — ghairi',
    pleaseCancel: 'Tafadhali ghairi kama hutaweza kuja, ili mtu mwingine apate nafasi yako.',
    promotedSubject: (title) => `Nafasi imepatikana: ${title}`,
    promotedPreheader: (when) => `Umesajiliwa! ${when}`,
    promotedHeading: (first) => `Habari njema${first ? `, ${first}` : ''} — umepata nafasi!`,
    promotedLine: (title) => `Nafasi imepatikana kwenye ${title}, na ni yako.`,
    cancelledSubject: (title) => `Imeghairiwa: ${title}`,
    cancelledHeading: (title) => `${title} imeghairiwa`,
    cancelledLine: (first, gym, title, when) => `Habari${first ? ` ${first}` : ''}, ${gym} imelazimika kughairi ${title} (${when}).`,
    reason: (r) => `Sababu: ${r}`,
    sorry: 'Samahani kwa mabadiliko haya.',
  },
};

export const EMAIL_TEXT: Record<Language, EmailText> = { en, fr, rw, sw };
