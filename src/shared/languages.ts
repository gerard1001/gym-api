import type { BuiltinTemplateKey } from './message-templates';

/** Languages GymPin speaks: English, Kinyarwanda, French, Swahili. */
export const LANGUAGES = ['en', 'rw', 'fr', 'sw'] as const;
export type Language = (typeof LANGUAGES)[number];

/** Each language's name in itself (for pickers). */
export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', rw: 'Ikinyarwanda', fr: 'Français', sw: 'Kiswahili' };

export function isLanguage(v: unknown): v is Language {
  return typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);
}

/**
 * "30 Nov 2026" in each language (Kinyarwanda: "30 Ugushyingo 2026"; Intl's own Kinyarwanda
 * order is year-first, which people don't use).
 */
export function longDateIn(d: string | null | undefined, language: Language): string {
  if (!d) return '';
  const date = new Date(`${d}T00:00:00Z`);
  if (language === 'rw') {
    const month = new Intl.DateTimeFormat('rw', { month: 'long', timeZone: 'UTC' }).format(date);
    return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()}`;
  }
  return date.toLocaleDateString(language === 'en' ? 'en-GB' : language, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * The built-in member messages in the other languages (English is DEFAULT_TEMPLATES).
 * Kinyarwanda and Swahili were drafted for review by native speakers before launch.
 */
/** "Sat, 5 Dec 2026, 17:30" in a timezone and language (rw: "Kuwa gatandatu, 5 Ukuboza 2026, 17:30"). */
export function dateTimeIn(at: Date, timeZone: string, language: Language): string {
  if (language === 'rw') {
    // ICU's short Kinyarwanda format is hard to read; build it from the long names.
    const part = (o: Intl.DateTimeFormatOptions, locale = 'rw') => new Intl.DateTimeFormat(locale, { ...o, timeZone }).format(at);
    const time = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, 'en-GB');
    return `${part({ weekday: 'long' })}, ${part({ day: 'numeric' }, 'en-GB')} ${part({ month: 'long' })} ${part({ year: 'numeric' }, 'en-GB')}, ${time}`;
  }
  return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(at);
}

export const TEMPLATE_TRANSLATIONS: Record<Exclude<Language, 'en'>, Record<BuiltinTemplateKey, string>> = {
  rw: {
    EXPIRING_SOON:
      'Muraho {{firstName}}, ifatabuguzi ryawe rya {{planName}} muri {{gymName}} rirarangira ku wa {{validUntil}} (hasigaye iminsi {{daysLeft}}). Ongera wishyure ku biro kugira ngo ukomeze imyitozo nta guhagarara.',
    EXPIRED:
      'Muraho {{firstName}}, ifatabuguzi ryawe muri {{gymName}} ryarangiye ku wa {{validUntil}}. Turagukumbuye — garuka wongere wishyure igihe cyose ushakiye. Ufite ikibazo? Hamagara {{gymPhone}}.',
    RECEIPT:
      'Murakoze {{firstName}}! {{gymName}} yakiriye {{amount}} (inyemezabwishyu {{receiptNumber}}). Ifatabuguzi ryawe rirakora kugeza ku wa {{validUntil}}.',
    BALANCE_DUE: 'Muraho {{firstName}}, haracyari umwenda wa {{balance}} ku ifatabuguzi ryawe muri {{gymName}}. Turakwinginze wishyure ku biro. Murakoze!',
    WELCOME: 'Murakaza neza muri {{gymName}}, {{firstName}}! Nimero yawe y’umunyamuryango ni {{memberNumber}}. Tuzabonane ku myitozo.',
    INACTIVE:
      'Muraho {{firstName}}, tumaze iminsi {{daysSinceVisit}} tutakubona muri {{gymName}}. Ifatabuguzi ryawe rirakora kugeza ku wa {{validUntil}} — ngwino dukorane imyitozo muri iki cyumweru!',
    BIRTHDAY: 'Isabukuru nziza {{firstName}}! 🎉 Twese muri {{gymName}} tukwifurije umwaka mwiza.',
    MEMBER_PAGE: 'Muraho {{firstName}}, reba ifatabuguzi ryawe rya {{gymName}} kandi uryongere hano: {{memberPageLink}}',
    CLAIM_CONFIRMED: 'Murakoze {{firstName}}! {{gymName}} yemeje ubwishyu bwawe bwa {{amount}}. Ifatabuguzi ryawe rirakora kugeza ku wa {{validUntil}}.',
    CLAIM_REJECTED: 'Muraho {{firstName}}, {{gymName}} ntiyashoboye kwemeza ubwishyu bwawe: {{reason}}. Twandikire cyangwa uduhamagare kuri {{gymPhone}}.',
    QR_CODE: 'Muraho {{firstName}}, dore kode yawe yo kwinjira muri {{gymName}} ({{memberNumber}}). Yerekane ku muryango. Isimbuye ikarita yose ya kera.',
  },
  fr: {
    EXPIRING_SOON:
      'Bonjour {{firstName}}, votre abonnement {{planName}} chez {{gymName}} se termine le {{validUntil}} (encore {{daysLeft}} jours). Renouvelez à l’accueil pour continuer à vous entraîner sans interruption.',
    EXPIRED:
      'Bonjour {{firstName}}, votre abonnement chez {{gymName}} s’est terminé le {{validUntil}}. Vous nous manquez — revenez renouveler quand vous voulez. Des questions ? Appelez le {{gymPhone}}.',
    RECEIPT: 'Merci {{firstName}} ! {{gymName}} a bien reçu {{amount}} (reçu {{receiptNumber}}). Votre abonnement est valable jusqu’au {{validUntil}}.',
    BALANCE_DUE: 'Bonjour {{firstName}}, il reste {{balance}} à payer sur votre abonnement {{gymName}}. Merci de régler à l’accueil.',
    WELCOME: 'Bienvenue chez {{gymName}}, {{firstName}} ! Votre numéro de membre est {{memberNumber}}. À bientôt à la salle.',
    INACTIVE:
      'Bonjour {{firstName}}, nous ne vous avons pas vu chez {{gymName}} depuis {{daysSinceVisit}} jours. Votre abonnement est valable jusqu’au {{validUntil}} — venez vous entraîner cette semaine !',
    BIRTHDAY: 'Joyeux anniversaire {{firstName}} ! 🎉 Toute l’équipe de {{gymName}} vous souhaite une excellente année.',
    MEMBER_PAGE: 'Bonjour {{firstName}}, consultez et renouvelez votre abonnement {{gymName}} ici : {{memberPageLink}}',
    CLAIM_CONFIRMED: 'Merci {{firstName}} ! {{gymName}} a confirmé votre paiement de {{amount}}. Votre abonnement est valable jusqu’au {{validUntil}}.',
    CLAIM_REJECTED: 'Bonjour {{firstName}}, {{gymName}} n’a pas pu confirmer votre paiement : {{reason}}. Contactez-nous au {{gymPhone}}.',
    QR_CODE: 'Bonjour {{firstName}}, voici votre code d’entrée pour {{gymName}} ({{memberNumber}}). Présentez-le à l’entrée. Il remplace toute ancienne carte.',
  },
  sw: {
    EXPIRING_SOON:
      'Habari {{firstName}}, uanachama wako wa {{planName}} katika {{gymName}} unaisha tarehe {{validUntil}} (zimebaki siku {{daysLeft}}). Lipia upya mapokezi ili uendelee na mazoezi bila kukatiza.',
    EXPIRED:
      'Habari {{firstName}}, uanachama wako katika {{gymName}} uliisha tarehe {{validUntil}}. Tunakukumbuka — rudi ulipie upya wakati wowote. Maswali? Piga {{gymPhone}}.',
    RECEIPT: 'Asante {{firstName}}! {{gymName}} imepokea {{amount}} (risiti {{receiptNumber}}). Uanachama wako ni halali hadi {{validUntil}}.',
    BALANCE_DUE: 'Habari {{firstName}}, bado kuna deni la {{balance}} kwenye uanachama wako wa {{gymName}}. Tafadhali lipa mapokezi. Asante!',
    WELCOME: 'Karibu {{gymName}}, {{firstName}}! Namba yako ya uanachama ni {{memberNumber}}. Tuonane gym.',
    INACTIVE:
      'Habari {{firstName}}, hatujakuona {{gymName}} kwa siku {{daysSinceVisit}}. Uanachama wako ni halali hadi {{validUntil}} — njoo ufanye mazoezi nasi wiki hii!',
    BIRTHDAY: 'Heri ya siku ya kuzaliwa {{firstName}}! 🎉 Sote katika {{gymName}} tunakutakia mwaka mwema.',
    MEMBER_PAGE: 'Habari {{firstName}}, tazama uanachama wako wa {{gymName}} na ulipie upya hapa: {{memberPageLink}}',
    CLAIM_CONFIRMED: 'Asante {{firstName}}! {{gymName}} imethibitisha malipo yako ya {{amount}}. Uanachama wako ni halali hadi {{validUntil}}.',
    CLAIM_REJECTED: 'Habari {{firstName}}, {{gymName}} haikuweza kuthibitisha malipo yako: {{reason}}. Tafadhali wasiliana nasi kupitia {{gymPhone}}.',
    QR_CODE: 'Habari {{firstName}}, hii ni namba yako ya kuingia {{gymName}} ({{memberNumber}}). Ionyeshe mlangoni. Inachukua nafasi ya kadi yoyote ya zamani.',
  },
};

/** A built-in message's default text in a language. */
export function builtinBody(key: BuiltinTemplateKey, language: Language, english: string): string {
  return language === 'en' ? english : TEMPLATE_TRANSLATIONS[language][key];
}
