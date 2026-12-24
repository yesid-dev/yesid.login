/**
 * The login service's privacy policy and terms, in the structure and voice of yesid.dev's legal pages.
 * Written from Yesito's recorded decisions and the service as built. No lawyer has reviewed them yet (S14).
 * Wording is legal text: change it deliberately, keep the three languages in step, and update `LEGAL_UPDATED`.
 */
import type { Locale } from '../copy.ts';

export interface LegalSection {
  id: string;
  heading: string;
  paragraphs?: readonly string[];
  list?: readonly string[];
  after?: readonly string[];
  subsections?: readonly LegalSection[];
}
export interface LegalPage {
  title: string;
  intro: string;
  updatedLabel: string;
  sections: readonly LegalSection[];
}

export const LEGAL_UPDATED = '2026-12-24';
const LEGAL_CONTACT = 'contact@yesid.dev';

export const privacy: Record<Locale, LegalPage> = {
  fr: {
    title: 'Politique de confidentialité',
    intro: 'Cette politique explique quels renseignements personnels le service de connexion recueille, pourquoi, où ils vont et quels droits la loi québécoise vous donne sur eux. Elle vise les personnes qui modifient le site d’un client. En bref : un courriel, un code temporaire et un journal des modifications. Aucune donnée de paiement, et aucun mot de passe à moins que vous choisissiez d’en ajouter un.',
    updatedLabel: 'Dernière mise à jour :',
    sections: [
      { id: 'who-i-am', heading: 'Qui je suis', paragraphs: ['login.yesid.dev est le service de connexion et l’éditeur de site de Yesid Fernando Otalora, qui exploite une entreprise individuelle au Québec, au Canada. Il permet aux propriétaires et aux employés de modifier le site d’un client. Cette politique ne vise pas les visiteurs du site d’un client ni les formulaires de ce site : chaque site a sa propre politique.'] },
      { id: 'which-laws-apply', heading: 'Lois applicables', paragraphs: ['yesid.dev est une entreprise québécoise : cette politique répond d’abord à la Loi sur la protection des renseignements personnels dans le secteur privé, modernisée par la Loi 25, reconnue comme essentiellement similaire à la loi fédérale. Lorsque des renseignements personnels traversent les frontières provinciales ou nationales, ou lorsque je travaille avec des clients ailleurs au Canada, la Loi sur la protection des renseignements personnels et les documents électroniques (LPRPDE) s’applique également. Je m’en tiens à la plus forte des deux protections.'] },
      { id: 'what-i-collect-and-how', heading: 'Ce que je recueille et comment', list: [
        'Votre adresse courriel, ajoutée par le propriétaire du site ou par moi.',
        'Un nom affiché, s’il y en a un; c’est souvent simplement le nom du site.',
        'Le site auquel vous avez accès et votre rôle.',
        'Des codes de connexion, conservés seulement sous forme hachée.',
        'Vos sessions de connexion.',
        'Si vous ajoutez une clé d’accès : sa clé publique, sa date d’ajout et, s’il y en a un, son nom. La clé privée reste sur votre appareil ou dans votre gestionnaire de mots de passe.',
        'Si vous activez la vérification en deux étapes : la clé secrète de votre application d’authentification, chiffrée, et vos codes de secours, conservés seulement sous forme hachée.',
        'Si vous ajoutez un mot de passe : il est conservé seulement sous forme hachée. Pour vérifier qu’il ne figure pas dans des fuites connues, seuls les 5 premiers caractères de son empreinte sont envoyés à Have I Been Pwned; le mot de passe lui-même ne quitte jamais login.yesid.dev.',
        'Si vous ajoutez un numéro de téléphone nord-américain (+1) pour recevoir des codes de connexion facultatifs par texto : votre numéro de téléphone, enregistré sur votre compte seulement après confirmation par code à usage unique. Un numéro en attente de confirmation est chiffré, et les codes par texto ainsi que les compteurs de limite sont conservés seulement sous forme hachée.',
        'Si vous connectez une application d’IA : le nom et l’adresse de l’application, le site et les permissions accordées (lecture, ou lecture et modification), la date de connexion et de dernière utilisation, ainsi que les codes d’autorisation et les jetons, conservés seulement sous forme hachée.',
        'Un journal de ce qui a été modifié, quand, par quel identifiant interne et, le cas échéant, par quelle application d’IA connectée, ainsi que des ajouts et retraits de personnes.',
        'Des données techniques comme votre adresse IP, pour limiter les tentatives et protéger le service.'
      ], subsections: [
        { id: 'preferences-stored-in-your-browser', heading: 'Préférences conservées dans votre navigateur', paragraphs: ['Votre navigateur garde aussi votre session, votre langue et votre thème sur votre appareil pour que le service fonctionne.'] },
        { id: 'sms-sign-in-codes', heading: 'Codes de connexion par texto (facultatifs)', paragraphs: ['L’ajout d’un numéro de téléphone nord-américain (+1) sur login.yesid.dev est entièrement facultatif et nécessite votre consentement explicite ainsi que la confirmation d’un code à 6 chiffres dans « Mon compte ». Les textos envoyés par yesid.dev (login.yesid.dev) par l’entremise de Telnyx servent uniquement à transmettre des codes de connexion et de vérification à usage unique, jamais à des fins de marketing ou de promotion. La fréquence des messages varie selon vos demandes (un texto par demande de code). Des frais de messagerie et de données peuvent s’appliquer selon votre forfait mobile. Vous pouvez vous désinscrire en tout temps en répondant ARRET, STOP ou PARAR, ou en retirant votre numéro dans « Mon compte »; pour obtenir de l’aide, répondez HELP ou écrivez à contact@yesid.dev.'] },
        { id: 'visit-counts', heading: 'Comptage des visites', paragraphs: ['Je compte les visites des pages de connexion, d’autorisation, de compte, des paramètres du site, des personnes et des pages juridiques avec Plausible Analytics, pour voir comment le service est utilisé. L’éditeur de site n’est pas compté. Au chargement d’une de ces pages, votre navigateur envoie à login.yesid.dev, qui le transmet à Plausible, le nom de la page, où le nom du site du client est remplacé par un nom générique et le reste de l’adresse est retiré, sauf les balises de campagne du lien, ainsi que le site d’origine (son adresse sans le chemin), la langue de l’interface (fr, en ou es) et le thème actif (clair ou sombre). Si vous passez entre les thèmes clair et sombre, un événement indiquant le thème choisi et la langue de l’interface est aussi envoyé. Le service transmet aussi à Plausible votre adresse IP et votre agent utilisateur, dont Plausible tire les catégories de navigateur, de système d’exploitation et d’appareil : Plausible déduit de l’adresse IP un pays, une région et une ville approximatifs et combine les deux valeurs à un sel renouvelé chaque jour pour compter les visiteurs de la journée, puis les élimine. Plausible n’utilise ni témoins, ni stockage du navigateur, ni identifiant persistant. Pour vous y opposer, écrivez à contact@yesid.dev.'] }
      ] },
      { id: 'why-i-collect-it', heading: 'Pourquoi je les recueille', list: [
        'Vous envoyer des codes de connexion à usage unique (par courriel, ou par texto si vous choisissez d’ajouter un numéro +1) et vous connecter.',
        'Vérifier à chaque demande que vous avez accès à ce site.',
        'Vous prévenir, ou prévenir le propriétaire, d’un ajout, d’un changement d’adresse ou de la connexion d’une application d’IA.',
        'Savoir qui a modifié quoi et régler les problèmes de sécurité.',
        'Compter les visites de ces pages et voir comment le service est utilisé.'
      ] },
      { id: 'where-it-goes', heading: 'Où vont vos renseignements', paragraphs: ['Ces fournisseurs traitent des renseignements à l’extérieur du Québec :'], list: [
        'Cloudflare : héberge le service et sa base de données, et utilise Cloudflare Turnstile pour vérifier les demandes de connexion contre les abus automatisés. Courriel, numéro de téléphone facultatif, codes hachés, sessions et journaux, dont ceux des requêtes, avec votre adresse IP, votre agent utilisateur et votre localisation approximative.',
        'Resend, aux États-Unis : envoie les courriels. Courriel et code.',
        'Telnyx, aux États-Unis, seulement si vous choisissez d’ajouter un numéro +1 pour les codes de connexion facultatifs par texto : votre numéro de téléphone et le texte du code à usage unique, uniquement pour livrer le texto.',
        'GitHub : conserve le contenu du site et ses modifications. Le service y ajoute un identifiant interne, et non votre nom ou votre courriel.',
        'Google, par l’API Gemini, seulement si vous utilisez la traduction de l’éditeur : le texte que vous choisissez de traduire. Lorsque la traduction intégrée est activée sur login.yesid.dev, le service transmet ce texte à l’API payante de Google sans envoyer votre courriel ni vos moyens de connexion, et du personnel autorisé de Google peut lire un texte signalé par les filtres de sécurité ou les systèmes de détection des abus de Google; sinon, il part depuis votre navigateur avec votre propre clé Google (sur l’offre gratuite de Google, Google peut utiliser ce texte pour améliorer ses produits et des personnes chez Google peuvent le lire). Ne traduisez pas de renseignements personnels ou confidentiels.',
        'Les applications d’IA que vous choisissez de connecter : seulement le contenu du site que vous les autorisez à lire ou à modifier, transmis directement à cette application selon sa propre politique de confidentialité. Votre courriel et vos moyens de connexion ne lui sont pas envoyés.',
        'Plausible Analytics (Plausible Insights OÜ, Estonie) : compte les visites des pages de connexion. Les données de visite sont traitées et conservées dans l’Union européenne.'
      ], after: [
        'Le propriétaire d’un site voit l’adresse courriel, le rôle, l’état et la dernière modification de chaque personne de ce site, et rien sur d’autres sites. Je peux voir ces renseignements pour faire fonctionner le service.',
        'À chaque modification enregistrée dans le dépôt du site, le service ajoute un identifiant interne, et non votre nom ou votre courriel. Ce que vous écrivez vous-même, dans le contenu ou le titre d’une modification, y est enregistré tel quel, sauf un titre contenant une adresse courriel, remplacé par un titre générique.'
      ] },
      { id: 'what-i-do-not-do', heading: 'Ce que je ne fais pas', list: [
        'Aucune vente de vos renseignements et aucun partage à des fins publicitaires.',
        'Aucun partage, aucune vente et aucune location de votre numéro de téléphone ni de votre consentement aux textos avec des tiers ou des sociétés affiliées à des fins de marketing ou de promotion. Votre numéro n’est transmis qu’à Telnyx, uniquement pour livrer les codes de connexion à usage unique que vous demandez.',
        'Aucune publicité et aucun suivi d’un site ou d’un appareil à l’autre.',
        'Aucune donnée de paiement, et aucun mot de passe à moins que vous choisissiez d’en ajouter un.'
      ] },
      { id: 'retention', heading: 'Conservation', list: [
        'Codes de connexion : valides 5 minutes, puis supprimés au prochain nettoyage quotidien.',
        'Sessions : valides 8 heures au plus, puis supprimées au prochain nettoyage quotidien.',
        'Clés d’accès : jusqu’à ce que vous les retiriez ou que votre compte soit supprimé.',
        'Vérification en deux étapes et mot de passe : jusqu’à ce que vous les retiriez ou que votre compte soit supprimé. Un code de secours est supprimé dès qu’il sert.',
        'Numéro de téléphone et codes par texto : votre numéro est conservé jusqu’à ce que vous le retiriez dans « Mon compte » ou que votre compte soit supprimé. Les codes par texto en attente expirent après 5 minutes et sont supprimés dès leur utilisation ou au prochain nettoyage quotidien; les compteurs hachés de limite SMS sont supprimés après 1 jour.',
        'Applications d’IA connectées : un code d’autorisation est valide 5 minutes; un jeton d’accès dure 1 heure et un jeton de renouvellement 30 jours, dans une limite maximale de 180 jours par connexion. Vous pouvez déconnecter une application en tout temps depuis « Paramètres du site ». Après révocation ou expiration, la connexion et ses jetons sont conservés 7 jours pour bloquer toute réutilisation, puis supprimés au nettoyage quotidien suivant.',
        'Données techniques servant à limiter les tentatives, comme votre adresse IP : supprimées de la base de données du service après 1 jour.',
        'Journaux : supprimés automatiquement par ce nettoyage une fois qu’ils ont 12 mois.',
        'Invitations non utilisées : elles expirent après 7 jours.',
        'Compte : tant que vous avez accès à un site. Après votre retrait, il est supprimé par ce nettoyage une fois qu’aucun journal ne s’y rattache, normalement au plus environ 12 mois plus tard.',
        'Comptage des visites : Plausible ne conserve que des statistiques agrégées et ne conserve jamais votre adresse IP ni votre agent utilisateur.',
        'Copies conservées par les fournisseurs : Resend garde les courriels qu’il envoie, codes compris, pendant 30 jours; Telnyx conserve les registres de livraison des textos selon ses propres pratiques de confidentialité et de conservation lorsque des codes par texto sont envoyés; Cloudflare garde les journaux du service, qui incluent votre adresse IP, votre agent utilisateur et votre localisation approximative, jusqu’à 7 jours et peut remettre la base de données dans son état de n’importe quel moment des 30 derniers jours; si vous utilisez la traduction intégrée, Google garde le texte envoyé et sa traduction pendant 55 jours pour détecter les abus; GitHub garde vos modifications dans l’historique du site.'
      ], after: ['Le nettoyage s’exécute une fois par jour. S’il échoue, la suppression attend le suivant.'] },
      { id: 'security', heading: 'Sécurité', paragraphs: ['Je réduis les risques d’abord en recueillant peu. Pour le reste : les codes sont conservés seulement sous forme hachée et expirent en 5 minutes, les sessions durent 8 heures au plus et chaque demande vérifie que vous avez accès à ce site. Les applications d’IA connectées utilisent des codes et jetons conservés sous forme hachée, limités à un seul site et à son contenu, qui prennent fin aussitôt si vous les déconnectez, si vous perdez accès au site ou si vos autres sessions sont fermées. Aucun système n’est parfaitement sûr, et je ne prétendrai pas le contraire.'] },
      { id: 'your-rights', heading: 'Vos droits', paragraphs: ['Selon la loi québécoise sur la protection des renseignements personnels dans le secteur privé, vous pouvez demander l’accès à vos renseignements, leur correction ou leur suppression, et poser des questions sur leur traitement. Écrivez à contact@yesid.dev : je réponds par écrit dans les 30 jours. Vous pouvez changer votre courriel ou retirer votre numéro de téléphone vous-même : connectez-vous à l’éditeur de votre site, puis ouvrez « Mon compte ». Vous pouvez aussi vous désinscrire des textos en tout temps en répondant ARRET, STOP ou PARAR, ou demander au propriétaire de votre site de vous retirer.'] },
      { id: 'confidentiality-incidents', heading: 'Incidents de confidentialité', paragraphs: ['Je tiens un registre des incidents de confidentialité et, si un incident visant vos renseignements personnels présente un risque de préjudice sérieux, je vous en aviserai ainsi que la Commission d’accès à l’information du Québec, comme la loi l’exige.'] },
      { id: 'privacy-officer', heading: 'Responsable de la protection des renseignements personnels', paragraphs: ['Je suis la personne responsable de la protection des renseignements personnels pour ce service. Titre : Responsable de la protection des renseignements personnels. Nom : Yesid Fernando Otalora. Contact : contact@yesid.dev.'] },
      { id: 'complaints', heading: 'Plaintes', paragraphs: ['Si le traitement de vos renseignements personnels vous préoccupe, écrivez-moi d’abord à contact@yesid.dev. Si ma réponse ne vous satisfait pas, vous pouvez porter plainte auprès de la Commission d’accès à l’information du Québec (CAI), l’organisme public qui veille à la protection des renseignements personnels au Québec. Pour les situations relevant de la loi fédérale, par exemple si vous êtes à l’extérieur du Québec, vous pouvez aussi vous adresser au Commissariat à la protection de la vie privée du Canada.'] },
      { id: 'changes-to-this-policy', heading: 'Modifications de cette politique', paragraphs: ['Si je modifie cette politique, je mettrai à jour cette page et la date indiquée en haut. Si un changement touche de façon importante le traitement de vos renseignements personnels, je l’indiquerai clairement ici.'] },
      { id: 'contact', heading: 'Contact', paragraphs: ['Pour toute question sur cette politique ou sur vos renseignements personnels : contact@yesid.dev. Vous pouvez m’écrire en français, en anglais ou en espagnol.'] }
    ]
  },
  en: {
    title: 'Privacy Policy',
    intro: 'This policy explains what personal information the login service collects, why, where it goes and the rights Quebec law gives you over it. It covers people who edit a client’s site. The short version: an email address, a temporary code and a log of edits. No payment data, and no password unless you choose to add one.',
    updatedLabel: 'Last updated:',
    sections: [
      { id: 'who-i-am', heading: 'Who I am', paragraphs: ['login.yesid.dev is the sign-in service and site editor of Yesid Fernando Otalora, operating as a sole proprietor in Quebec, Canada. It lets Owners and Employees edit a client’s site. This policy does not cover visitors to a client’s site or that site’s forms: each site has its own policy.'] },
      { id: 'which-laws-apply', heading: 'Which laws apply', paragraphs: ['yesid.dev is a Quebec business, so this policy is written first for Quebec’s Act respecting the protection of personal information in the private sector, as modernized by Law 25, which is recognized as substantially similar to Canada’s federal law. When personal information crosses provincial or national borders, or when I work with clients elsewhere in Canada, the federal Personal Information Protection and Electronic Documents Act (PIPEDA) applies as well. I hold myself to whichever protection is stronger.'] },
      { id: 'what-i-collect-and-how', heading: 'What I collect and how', list: [
        'Your email address, added by the site’s Owner or by me.',
        'A display name, if there is one; it is often just the site’s name.',
        'The site you can access and your role.',
        'Sign-in codes, kept only in hashed form.',
        'Your sign-in sessions.',
        'If you add a passkey: its public key, when it was added and, if it has one, its name. The private key stays on your device or in your password manager.',
        'If you turn on two-step verification: your authenticator app’s secret key, encrypted, and your recovery codes, kept only in hashed form.',
        'If you add a password: it is kept only in hashed form. To check it against known breaches, only the first 5 characters of its hash are sent to Have I Been Pwned; the password itself never leaves login.yesid.dev.',
        'If you add a North American (+1) phone number for optional SMS sign-in codes: your phone number, stored on your account only after you confirm it with a one-time code. Pending enrollment numbers are encrypted, and SMS codes and rate-limit records are kept only in hashed form.',
        'If you connect an AI app: the app’s name and address, the site and permissions you allowed (read, or read and change), when it was connected and last used, and its authorization codes and tokens, kept only in hashed form.',
        'A log of what was edited, when, by which internal ID and, if applicable, by which connected AI app, and of people being added and removed.',
        'Technical data such as your IP address, to limit attempts and protect the service.'
      ], subsections: [
        { id: 'preferences-stored-in-your-browser', heading: 'Preferences stored in your browser', paragraphs: ['Your browser also keeps your session, language and theme on your device so the service works.'] },
        { id: 'sms-sign-in-codes', heading: 'Optional SMS sign-in codes', paragraphs: ['Adding a North American (+1) phone number on login.yesid.dev is completely optional and requires your explicit consent and confirmation with a 6-digit code in “My account”. Text messages sent by yesid.dev (login.yesid.dev) through Telnyx are used solely to deliver one-time sign-in and verification codes, never for marketing or promotional messages. Message frequency varies based on your requests (one message per code request). Message and data rates may apply under your wireless plan. You can opt out at any time by replying STOP, ARRET or PARAR, or by removing your number in “My account”; for help, reply HELP or write to contact@yesid.dev.'] },
        { id: 'visit-counts', heading: 'Visit counts', paragraphs: ['I count visits to the sign-in, authorization, account, site settings, people and legal pages with Plausible Analytics, to see how the service is used. The site editor is not counted. When one of these pages loads, your browser sends login.yesid.dev, which forwards it to Plausible, the name of the page, with the client site’s name replaced by a placeholder and the rest of the address removed except campaign tags in the link, the referring site (its address without the path), the interface language (fr, en or es) and the active theme (light or dark). If you switch between light and dark themes, an event carrying the chosen theme and interface language is also sent. The service also passes Plausible your IP address and User-Agent, from which Plausible takes your browser, operating-system and device category: Plausible derives an approximate country, region and city from the IP address and combines both values with a salt that changes every day to count that day’s visitors, then discards them. Plausible uses no cookies, no browser storage and no persistent identifier. To object, write to contact@yesid.dev.'] }
      ] },
      { id: 'why-i-collect-it', heading: 'Why I collect it', list: [
        'To send you one-time sign-in codes (by email, or by text message if you choose to add a +1 phone number) and sign you in.',
        'To check on every request that you have access to that site.',
        'To tell you or the Owner about an addition, a change of address or a connected AI app.',
        'To know who edited what, and to deal with security problems.',
        'To count visits to these pages and see how the service is used.'
      ] },
      { id: 'where-it-goes', heading: 'Where it goes', paragraphs: ['These providers process information outside Quebec:'], list: [
        'Cloudflare: hosts the service and its database, and uses Cloudflare Turnstile to check sign-in requests for automated abuse. Email, optional phone number, hashed codes, sessions and logs, including request logs with your IP address, User-Agent and approximate location.',
        'Resend, in the United States: sends the emails. Email and code.',
        'Telnyx, in the United States, only if you choose to add a +1 phone number for optional SMS sign-in codes: your phone number and the one-time code text, solely to deliver the text message.',
        'GitHub: stores the site’s content and its edits. The service adds an internal ID there, not your name or email.',
        'Google, through the Gemini API, only if you use the editor’s translation: the text you choose to translate. When built-in translation is enabled on login.yesid.dev, the service forwards that text to Google’s paid API without sending your email address or sign-in methods, and authorized Google employees may read text flagged by Google’s safety filters or abuse detection systems; otherwise it is sent from your browser with your own Google key (on Google’s free tier, Google may use that text to improve its products and people at Google may read it). Do not translate personal or confidential information.',
        'AI apps you choose to connect: only the site content you allow them to read or change, sent directly to that app under its own privacy policy. Your email address and sign-in methods are not sent to it.',
        'Plausible Analytics (Plausible Insights OÜ, Estonia): counts visits to the sign-in pages. Visit data is processed and stored in the European Union.'
      ], after: [
        'A site’s Owner sees the email address, role, status and last edit of each person on that site, and nothing about other sites. I can see this information to run the service.',
        'To each edit saved in the site’s repository, the service adds an internal ID, not your name or email. What you write yourself, in the content or in an edit’s title, is saved there as written, except that a title containing an email address is replaced with a generic one.'
      ] },
      { id: 'what-i-do-not-do', heading: 'What I do not do', list: [
        'No selling of your information and no sharing it for advertising.',
        'No sharing, selling or renting of your phone number or SMS opt-in consent with third parties or affiliates for marketing or promotional purposes. Your phone number is shared only with Telnyx as needed to deliver the one-time sign-in codes you request.',
        'No advertising, and no tracking across sites or devices.',
        'No payment data, and no password unless you choose to add one.'
      ] },
      { id: 'retention', heading: 'Retention', list: [
        'Sign-in codes: valid for 5 minutes, then deleted by the next daily cleanup.',
        'Sessions: valid for 8 hours at most, then deleted by the next daily cleanup.',
        'Passkeys: until you remove them or your account is deleted.',
        'Two-step verification and password: until you remove them or your account is deleted. A recovery code is deleted as soon as it is used.',
        'Phone number and SMS codes: your phone number is kept until you remove it in “My account” or your account is deleted. Pending SMS sign-in and enrollment codes expire after 5 minutes and are deleted on use or at the next daily cleanup; hashed SMS rate-limit records are deleted after 1 day.',
        'Connected AI apps: an authorization code is valid for 5 minutes; an access token lasts 1 hour and a refresh token lasts 30 days, up to 180 days at most per connection. You can disconnect an app at any time from “Site settings”. After a connection is disconnected or expires, it and its tokens are kept for 7 days to block reuse, then deleted by the next daily cleanup.',
        'Technical data used to limit attempts, such as your IP address: deleted from the service’s database after 1 day.',
        'Logs: deleted automatically by the same cleanup once they are 12 months old.',
        'Unused invitations: they expire after 7 days.',
        'Account: as long as you have access to a site. After you are removed, it is deleted by the same cleanup once no log refers to it, normally no more than about 12 months later.',
        'Visit counts: Plausible keeps only aggregate statistics and never stores your IP address or User-Agent.',
        'Copies kept by providers: Resend keeps the emails it sends, codes included, for 30 days; Telnyx keeps message delivery records under its own privacy and retention practices when SMS codes are sent; Cloudflare keeps service logs, which include your IP address, User-Agent and approximate location, for up to 7 days and can return the database to its state at any moment in the last 30 days; if you use built-in translation, Google keeps the text sent and its translation for 55 days to detect abuse; GitHub keeps your edits in the site’s history.'
      ], after: ['The cleanup runs once a day. If a run fails, deletion waits for the next one.'] },
      { id: 'security', heading: 'Security', paragraphs: ['I reduce risk first by collecting little. Beyond that: codes are kept only in hashed form and expire in 5 minutes, sessions last 8 hours at most, and every request checks that you have access to that site. Connected AI apps use codes and tokens kept only in hashed form, limited to one site and its content, and their access ends at once if you disconnect them, lose access to the site or have your other sessions signed out. No system is perfectly secure, and I will not pretend otherwise.'] },
      { id: 'your-rights', heading: 'Your rights', paragraphs: ['Under Quebec’s Act respecting the protection of personal information in the private sector, you can ask to access, correct or delete your information, and ask questions about how it is handled. Write to contact@yesid.dev: I answer in writing within 30 days. You can change your email or remove your phone number yourself: sign in to your site’s editor, then open “My account”. You can also opt out of text messages at any time by replying STOP, ARRET or PARAR, or ask your site’s Owner to remove you.'] },
      { id: 'confidentiality-incidents', heading: 'Confidentiality incidents', paragraphs: ['I keep a register of confidentiality incidents, and if an incident involving your personal information presents a risk of serious injury, I will notify you and the Commission d’accès à l’information du Québec, as the law requires.'] },
      { id: 'privacy-officer', heading: 'Privacy Officer', paragraphs: ['I am the person in charge of the protection of personal information for this service. Title: Privacy Officer. Name: Yesid Fernando Otalora. Contact: contact@yesid.dev.'] },
      { id: 'complaints', heading: 'Complaints', paragraphs: ['If anything about how I handle your personal information concerns you, please contact me first at contact@yesid.dev. If my answer does not satisfy you, you may file a complaint with the Commission d’accès à l’information du Québec (CAI), the public body that oversees the protection of personal information in Quebec. For matters that fall under federal law, for example if you are outside Quebec, you may also contact the Office of the Privacy Commissioner of Canada.'] },
      { id: 'changes-to-this-policy', heading: 'Changes to this policy', paragraphs: ['If I change this policy, I will update this page and the date at the top. If a change materially affects how your personal information is handled, I will say so plainly here.'] },
      { id: 'contact', heading: 'Contact', paragraphs: ['For any question about this policy or about your personal information: contact@yesid.dev. You are welcome to write in English, French or Spanish.'] }
    ]
  },
  es: {
    title: 'Política de privacidad',
    intro: 'Esta política explica qué información personal recopila el servicio de inicio de sesión, por qué, a dónde va y qué derechos le da la ley de Quebec sobre ella. Se aplica a las personas que editan el sitio de un cliente. En resumen: un correo electrónico, un código temporal y un registro de ediciones. Sin datos de pago, y sin contraseña a menos que decida agregar una.',
    updatedLabel: 'Última actualización:',
    sections: [
      { id: 'who-i-am', heading: 'Quién soy', paragraphs: ['login.yesid.dev es el servicio de inicio de sesión y el editor de sitios de Yesid Fernando Otalora, quien opera una empresa individual en Quebec, Canadá. Permite a los propietarios y empleados editar el sitio de un cliente. Esta política no cubre a los visitantes del sitio de un cliente ni los formularios de ese sitio: cada sitio tiene su propia política.'] },
      { id: 'which-laws-apply', heading: 'Qué leyes se aplican', paragraphs: ['yesid.dev es una empresa de Quebec, así que esta política está escrita primero para la Ley de protección de la información personal en el sector privado (Quebec), modernizada por la Ley 25 de Quebec, reconocida como esencialmente similar a la ley federal de Canadá. Cuando la información personal cruza fronteras provinciales o nacionales, o cuando trabajo con clientes en otras partes de Canadá, también se aplica PIPEDA (la ley federal canadiense de protección de datos personales). Me atengo siempre a la protección que sea más fuerte.'] },
      { id: 'what-i-collect-and-how', heading: 'Qué recopilo y cómo', list: [
        'Su correo electrónico, añadido por el propietario del sitio o por mí.',
        'Un nombre visible, si lo hay; a menudo es solo el nombre del sitio.',
        'El sitio al que tiene acceso y su rol.',
        'Códigos de inicio de sesión, guardados solo en forma de hash.',
        'Sus sesiones.',
        'Si agrega una llave de acceso: su clave pública, cuándo se agregó y, si tiene uno, su nombre. La clave privada se queda en su dispositivo o en su gestor de contraseñas.',
        'Si activa la verificación en dos pasos: la clave secreta de su aplicación de autenticación, cifrada, y sus códigos de recuperación, guardados solo en forma de hash.',
        'Si agrega una contraseña: se guarda solo en forma de hash. Para comprobar que no aparece en filtraciones conocidas, solo se envían a Have I Been Pwned los 5 primeros caracteres de su hash; la contraseña misma nunca sale de login.yesid.dev.',
        'Si agrega un número de teléfono de América del Norte (+1) para recibir códigos opcionales de inicio de sesión por mensaje de texto: su número de teléfono, guardado en su cuenta solo después de confirmarlo con un código de un solo uso. El número pendiente de confirmación se guarda cifrado, y los códigos por mensaje de texto y los registros de límite se conservan solo en forma de hash.',
        'Si conecta una aplicación de IA: el nombre y la dirección de la aplicación, el sitio y los permisos otorgados (lectura, o lectura y cambios), la fecha de conexión y de último uso, y sus códigos de autorización y tokens, guardados solo en forma de hash.',
        'Un registro de qué se editó, cuándo, con qué identificador interno y, en su caso, desde qué aplicación de IA conectada, y de las personas añadidas y quitadas.',
        'Datos técnicos como su dirección IP, para limitar los intentos y proteger el servicio.'
      ], subsections: [
        { id: 'preferences-stored-in-your-browser', heading: 'Preferencias guardadas en su navegador', paragraphs: ['Su navegador también guarda su sesión, idioma y tema en su dispositivo para que el servicio funcione.'] },
        { id: 'sms-sign-in-codes', heading: 'Códigos de inicio de sesión por mensaje de texto (opcionales)', paragraphs: ['Agregar un número de teléfono de América del Norte (+1) en login.yesid.dev es completamente opcional y requiere su consentimiento explícito y la confirmación mediante un código de 6 dígitos en «Mi cuenta». Los mensajes de texto enviados por yesid.dev (login.yesid.dev) a través de Telnyx se utilizan únicamente para entregar códigos de inicio de sesión y verificación de un solo uso, nunca con fines de marketing ni promoción. La frecuencia de los mensajes varía según sus solicitudes (un mensaje por solicitud de código). Pueden aplicarse tarifas de mensajes y datos según su plan móvil. Puede darse de baja en cualquier momento respondiendo PARAR, STOP o ARRET, o quitando su número en «Mi cuenta»; para obtener ayuda, responda HELP o escriba a contact@yesid.dev.'] },
        { id: 'visit-counts', heading: 'Recuento de visitas', paragraphs: ['Cuento las visitas a las páginas de inicio de sesión, de autorización, de cuenta, de configuración del sitio, de personas y legales con Plausible Analytics, para ver cómo se usa el servicio. El editor del sitio no se cuenta. Cuando se carga una de estas páginas, su navegador envía a login.yesid.dev, que lo reenvía a Plausible, el nombre de la página, con el nombre del sitio del cliente sustituido por uno genérico y el resto de la dirección eliminado salvo las etiquetas de campaña del enlace, el sitio de referencia (su dirección sin la ruta), el idioma de la interfaz (fr, en o es) y el tema activo (claro u oscuro). Si cambia entre los temas claro y oscuro, también se envía un evento con el tema elegido y el idioma de la interfaz. El servicio también pasa a Plausible su dirección IP y su agente de usuario, de los que Plausible obtiene su tipo de navegador, sistema operativo y dispositivo: Plausible deduce de la dirección IP un país, una región y una ciudad aproximados y combina ambos valores con una sal que cambia cada día para contar los visitantes de ese día, y luego los descarta. Plausible no usa cookies, ni almacenamiento del navegador, ni identificadores persistentes. Para oponerse, escriba a contact@yesid.dev.'] }
      ] },
      { id: 'why-i-collect-it', heading: 'Por qué la recopilo', list: [
        'Para enviarle códigos de inicio de sesión de un solo uso (por correo electrónico, o por mensaje de texto si decide agregar un número +1) e iniciar su sesión.',
        'Para comprobar en cada solicitud que tiene acceso a ese sitio.',
        'Para avisarle a usted o al propietario de una incorporación, de un cambio de correo o de la conexión de una aplicación de IA.',
        'Para saber quién editó qué y resolver problemas de seguridad.',
        'Para contar las visitas a estas páginas y ver cómo se usa el servicio.'
      ] },
      { id: 'where-it-goes', heading: 'A dónde va', paragraphs: ['Estos proveedores tratan información fuera de Quebec:'], list: [
        'Cloudflare: aloja el servicio y su base de datos, y usa Cloudflare Turnstile para comprobar las solicitudes de inicio de sesión contra abusos automatizados. Correo, número de teléfono opcional, códigos en hash, sesiones y registros, incluidos los de solicitudes, con su dirección IP, su agente de usuario y su ubicación aproximada.',
        'Resend, en Estados Unidos: envía los correos. Correo y código.',
        'Telnyx, en Estados Unidos, solo si decide agregar un número +1 para los códigos opcionales de inicio de sesión por mensaje de texto: su número de teléfono y el texto del código de un solo uso, únicamente para entregar el mensaje de texto.',
        'GitHub: guarda el contenido del sitio y sus ediciones. El servicio añade allí un identificador interno, no su nombre ni su correo.',
        'Google, mediante la API de Gemini, solo si usted usa la traducción del editor: el texto que elige traducir. Cuando la traducción integrada está activada en login.yesid.dev, el servicio envía ese texto a la API de pago de Google sin enviar su correo electrónico ni sus métodos de inicio de sesión, y personal autorizado de Google puede leer un texto señalado por los filtros de seguridad o los sistemas de detección de abusos de Google; de lo contrario, se envía desde su navegador con su propia clave de Google (en el nivel gratuito de Google, Google puede usar ese texto para mejorar sus productos y personas de Google pueden leerlo). No traduzca información personal ni confidencial.',
        'Las aplicaciones de IA que decida conectar: solo el contenido del sitio que les permita leer o cambiar, enviado directamente a esa aplicación bajo su propia política de privacidad. No se le envían su correo electrónico ni sus métodos de inicio de sesión.',
        'Plausible Analytics (Plausible Insights OÜ, Estonia): cuenta las visitas a las páginas de inicio de sesión. Los datos de las visitas se procesan y almacenan en la Unión Europea.'
      ], after: [
        'El propietario de un sitio ve el correo, el rol, el estado y la última edición de cada persona de ese sitio, y nada sobre otros sitios. Yo puedo ver esta información para operar el servicio.',
        'A cada edición guardada en el repositorio del sitio, el servicio añade un identificador interno, no su nombre ni su correo. Lo que usted escribe, en el contenido o en el título de una edición, se guarda allí tal como lo escribe, salvo un título con una dirección de correo, que se sustituye por uno genérico.'
      ] },
      { id: 'what-i-do-not-do', heading: 'Lo que no hago', list: [
        'Sin venta de su información y sin compartirla con fines publicitarios.',
        'Sin compartir, vender ni alquilar su número de teléfono ni su consentimiento para mensajes de texto con terceros o afiliados con fines de marketing o promoción. Su número se transmite únicamente a Telnyx, solo para entregar los códigos de inicio de sesión de un solo uso que usted solicite.',
        'Sin publicidad y sin rastreo entre sitios o dispositivos.',
        'Sin datos de pago, y sin contraseña a menos que decida agregar una.'
      ] },
      { id: 'retention', heading: 'Conservación', list: [
        'Códigos de inicio de sesión: válidos durante 5 minutos, luego se eliminan en la siguiente limpieza diaria.',
        'Sesiones: válidas 8 horas como máximo, luego se eliminan en la siguiente limpieza diaria.',
        'Llaves de acceso: hasta que las quite o se elimine su cuenta.',
        'Verificación en dos pasos y contraseña: hasta que las quite o se elimine su cuenta. Un código de recuperación se elimina en cuanto se usa.',
        'Número de teléfono y códigos por mensaje de texto: su número se conserva hasta que lo quite en «Mi cuenta» o se elimine su cuenta. Los códigos por mensaje de texto pendientes vencen después de 5 minutos y se eliminan al usarse o en la siguiente limpieza diaria; los registros en hash de límites de SMS se eliminan después de 1 día.',
        'Aplicaciones de IA conectadas: un código de autorización es válido durante 5 minutos; un token de acceso dura 1 hora y un token de renovación 30 días, hasta un máximo de 180 días por conexión. Puede desconectar una aplicación en cualquier momento desde «Configuración del sitio». Después de desconectarla o al vencer, la conexión y sus tokens se conservan 7 días para bloquear su reutilización y luego se eliminan en la siguiente limpieza diaria.',
        'Datos técnicos usados para limitar los intentos, como su dirección IP: se eliminan de la base de datos del servicio después de 1 día.',
        'Registros: esa limpieza los elimina automáticamente cuando cumplen 12 meses.',
        'Invitaciones sin usar: vencen después de 7 días.',
        'Cuenta: mientras tenga acceso a un sitio. Después de que lo quiten, esa limpieza la elimina cuando ningún registro se refiera a ella, normalmente como máximo unos 12 meses después.',
        'Recuento de visitas: Plausible solo guarda estadísticas agregadas y nunca guarda su dirección IP ni su agente de usuario.',
        'Copias que guardan los proveedores: Resend guarda los correos que envía, incluidos los códigos, durante 30 días; Telnyx conserva los registros de entrega de los mensajes de texto según sus propias prácticas de privacidad y conservación cuando se envían códigos por texto; Cloudflare guarda los registros del servicio, que incluyen su dirección IP, su agente de usuario y su ubicación aproximada, hasta 7 días y puede devolver la base de datos a su estado en cualquier momento de los últimos 30 días; si usa la traducción integrada, Google guarda el texto enviado y su traducción durante 55 días para detectar abusos; GitHub guarda sus ediciones en el historial del sitio.'
      ], after: ['La limpieza se ejecuta una vez al día. Si falla, la eliminación espera a la siguiente.'] },
      { id: 'security', heading: 'Seguridad', paragraphs: ['Reduzco el riesgo, ante todo, recopilando poco. Más allá de eso: los códigos se guardan solo en forma de hash y vencen en 5 minutos, las sesiones duran 8 horas como máximo y cada solicitud comprueba que usted tiene acceso a ese sitio. Las aplicaciones de IA conectadas usan códigos y tokens guardados solo en forma de hash, limitados a un solo sitio y a su contenido, y su acceso termina al instante si las desconecta, pierde acceso al sitio o se cierran sus demás sesiones. Ningún sistema es perfectamente seguro, y no voy a fingir lo contrario.'] },
      { id: 'your-rights', heading: 'Sus derechos', paragraphs: ['Según la ley de Quebec sobre la protección de la información personal en el sector privado, usted puede pedir acceso a su información, su corrección o su eliminación, y hacer preguntas sobre su tratamiento. Escriba a contact@yesid.dev: respondo por escrito en un plazo de 30 días. Puede cambiar su correo o quitar su número de teléfono usted mismo: inicie sesión en el editor de su sitio y luego abra «Mi cuenta». También puede darse de baja de los mensajes de texto en cualquier momento respondiendo PARAR, STOP o ARRET, o pedir al propietario de su sitio que lo quite.'] },
      { id: 'confidentiality-incidents', heading: 'Incidentes de confidencialidad', paragraphs: ['Llevo un registro de los incidentes de confidencialidad y, si un incidente que involucre su información personal presenta un riesgo de perjuicio serio, se lo notificaré a usted y a la Comisión de acceso a la información de Quebec (CAI, Commission d’accès à l’information du Québec), como lo exige la ley.'] },
      { id: 'privacy-officer', heading: 'Responsable de privacidad', paragraphs: ['Yo soy la persona a cargo de la protección de la información personal de este servicio. Cargo: Responsable de privacidad. Nombre: Yesid Fernando Otalora. Contacto: contact@yesid.dev.'] },
      { id: 'complaints', heading: 'Quejas', paragraphs: ['Si algo en la manera en que manejo su información personal le preocupa, por favor contácteme primero en contact@yesid.dev. Si mi respuesta no le satisface, puede presentar una queja ante la Comisión de acceso a la información de Quebec (CAI), el organismo público que supervisa la protección de la información personal en Quebec. Para asuntos que corresponden a la ley federal, por ejemplo si usted está fuera de Quebec, también puede contactar al Comisionado de Privacidad de Canadá.'] },
      { id: 'changes-to-this-policy', heading: 'Cambios a esta política', paragraphs: ['Si cambio esta política, actualizaré esta página y la fecha que aparece arriba. Si un cambio afecta de manera sustancial la forma en que se maneja su información personal, lo diré aquí con claridad.'] },
      { id: 'contact', heading: 'Contacto', paragraphs: ['Para cualquier pregunta sobre esta política o sobre su información personal: contact@yesid.dev. Con gusto puede escribirme en español, inglés o francés.'] }
    ]
  }
};

export const terms: Record<Locale, LegalPage> = {
  fr: {
    title: 'Conditions d’utilisation',
    intro: 'Ces conditions s’appliquent au service de connexion et à l’éditeur de site offerts à login.yesid.dev, exploités par Yesid Fernando Otalora, travailleur autonome au Québec, Canada. En vous connectant, vous les acceptez.',
    updatedLabel: 'Dernière mise à jour :',
    sections: [
      { id: 'what-this-service-is', heading: 'Ce qu’est ce service', paragraphs: ['Il permet aux personnes autorisées de modifier le contenu du site d’un client. Toute entente sur la création ou l’entretien d’un site est distincte et l’emporte sur ces conditions en cas de contradiction.'] },
      { id: 'who-can-use-it', heading: 'Qui peut l’utiliser', paragraphs: ['Seules les personnes ajoutées par le propriétaire du site, ou par moi, peuvent se connecter. Le propriétaire décide qui a accès à son site et il est responsable des personnes qu’il ajoute.'] },
      { id: 'your-access', heading: 'Votre accès', list: [
        'Votre code est personnel. Ne le partagez avec personne.',
        'Utilisez une adresse courriel à laquelle vous seul avez accès.',
        'Si vous ajoutez un numéro de téléphone, utilisez un numéro que vous seul contrôlez.',
        'Si vous pensez que quelqu’un d’autre a accès à votre compte, écrivez à contact@yesid.dev sans tarder.'
      ] },
      { id: 'sms-sign-in-codes', heading: 'Codes de connexion par texto (facultatifs)', paragraphs: ['Lorsque cette option est activée sur login.yesid.dev, vous pouvez ajouter volontairement un numéro de téléphone nord-américain (+1) dans « Mon compte » pour recevoir des codes de connexion et de vérification à usage unique par texto de yesid.dev (login.yesid.dev), transmis par Telnyx.'], list: [
        'Consentement : vous ne recevez des textos que si vous ajoutez votre numéro, confirmez votre consentement et validez le numéro avec un code à 6 chiffres dans « Mon compte ». Aucun message de marketing ni de promotion n’est envoyé.',
        'Fréquence des messages : la fréquence varie selon vos demandes (un texto par demande de code de connexion ou de confirmation, jusqu’à 3 codes par heure et 5 par jour par numéro).',
        'Frais de messagerie et de données : des frais de messagerie et de données peuvent s’appliquer selon votre forfait mobile.',
        'Désinscription : répondez ARRET, STOP ou PARAR en tout temps pour ne plus recevoir de textos, ou retirez votre numéro dans « Mon compte ». Les codes par courriel et les clés d’accès continuent de fonctionner.',
        'Aide : répondez HELP pour obtenir de l’aide ou écrivez à contact@yesid.dev.',
        'Fournisseurs de téléphonie : les fournisseurs de services sans fil ne sont pas responsables des messages retardés ou non livrés.'
      ] },
      { id: 'your-content', heading: 'Votre contenu', paragraphs: ['Le contenu du site appartient à son propriétaire ou à ceux dont il tient ses droits, et il répond de ce que le site affirme. Une modification enregistrée peut être publiée sur le site en ligne automatiquement, en quelques minutes : relisez avant d’enregistrer.'] },
      { id: 'acceptable-use', heading: 'Utilisation acceptable', paragraphs: ['Vous acceptez de ne pas :'], list: [
        'publier un contenu illégal ou trompeur, ou qui porte atteinte aux droits d’autrui;',
        'tenter de contourner les limites d’accès, ni d’atteindre le site d’un autre client;',
        'perturber ou surcharger le service, ou l’utiliser pour envoyer des messages indésirables.'
      ] },
      { id: 'removing-access', heading: 'Retrait d’accès', paragraphs: ['Le propriétaire peut retirer un employé à tout moment. Je peux suspendre un accès pour protéger le service ou un site, ou en cas de non-respect de ces conditions.'] },
      { id: 'no-warranty', heading: 'Absence de garantie', paragraphs: ['Le service est offert tel quel. Je travaille à le garder fiable et sécuritaire, mais je ne garantis pas qu’il sera toujours disponible ou sans erreur. Il repose aussi sur des fournisseurs que je ne contrôle pas.'] },
      { id: 'limitation-of-liability', heading: 'Limitation de responsabilité', paragraphs: ['Dans la mesure permise par la loi applicable, je ne suis pas responsable des dommages indirects découlant de l’utilisation du service. Rien dans ces conditions n’exclut ni ne limite une responsabilité qui ne peut l’être selon les lois du Québec.'] },
      { id: 'your-personal-information', heading: 'Vos renseignements personnels', paragraphs: ['La politique de confidentialité explique comment ils sont traités.'] },
      { id: 'governing-law', heading: 'Droit applicable', paragraphs: ['Ces conditions sont régies par les lois du Québec et les lois du Canada qui s’y appliquent. Sous réserve de toute règle d’ordre public vous accordant un autre tribunal, les litiges relèvent des tribunaux compétents du district judiciaire de Montréal.'] },
      { id: 'changes', heading: 'Modifications', paragraphs: ['Je peux mettre à jour ces conditions. La date en haut de la page indique la version en vigueur. Continuer d’utiliser le service après une mise à jour signifie que vous l’acceptez.'] },
      { id: 'contact', heading: 'Contact', paragraphs: ['Écrivez à contact@yesid.dev, en français, en anglais ou en espagnol.'] }
    ]
  },
  en: {
    title: 'Terms of Use',
    intro: 'These terms apply to the login service and site editor at login.yesid.dev, run by Yesid Fernando Otalora, a sole proprietor in Quebec, Canada. By signing in, you accept them.',
    updatedLabel: 'Last updated:',
    sections: [
      { id: 'what-this-service-is', heading: 'What this service is', paragraphs: ['It lets authorized people edit the content of a client’s site. Any agreement about building or maintaining a site is separate, and it prevails over these terms if they conflict.'] },
      { id: 'who-can-use-it', heading: 'Who can use it', paragraphs: ['Only people added by the site’s Owner, or by me, can sign in. The Owner decides who has access to their site and is responsible for the people they add.'] },
      { id: 'your-access', heading: 'Your access', list: [
        'Your code is personal. Do not share it with anyone.',
        'Use an email address that only you can access.',
        'If you add a phone number, use a number that only you control.',
        'If you think someone else has access to your account, write to contact@yesid.dev right away.'
      ] },
      { id: 'sms-sign-in-codes', heading: 'Optional SMS sign-in codes', paragraphs: ['When this option is enabled on login.yesid.dev, you may voluntarily add a North American (+1) phone number in “My account” to receive one-time sign-in and verification codes by text message from yesid.dev (login.yesid.dev), delivered through Telnyx.'], list: [
        'Consent: you receive text messages only if you add your number, give your consent and confirm the number with a 6-digit code in “My account”. No marketing or promotional messages are sent.',
        'Message frequency: frequency varies based on your requests (one text message per sign-in or confirmation code request, capped at 3 codes per hour and 5 per day per number).',
        'Message and data rates: message and data rates may apply under your wireless plan.',
        'Opt-out: reply STOP, ARRET or PARAR at any time to stop receiving text messages, or remove your number in “My account”. Email codes and passkeys continue to work.',
        'Help: reply HELP for help or write to contact@yesid.dev.',
        'Carriers: wireless carriers are not liable for delayed or undelivered messages.'
      ] },
      { id: 'your-content', heading: 'Your content', paragraphs: ['A site’s content belongs to its Owner or to those they hold rights from, and the Owner answers for what the site says. A saved edit can go live on the site automatically within minutes, so check it before saving.'] },
      { id: 'acceptable-use', heading: 'Acceptable use', paragraphs: ['You agree not to:'], list: [
        'publish content that is illegal or deceptive, or that infringes the rights of others;',
        'try to get around access limits or reach another client’s site;',
        'disrupt or overload the service, or use it to send unwanted messages.'
      ] },
      { id: 'removing-access', heading: 'Removing access', paragraphs: ['The Owner can remove an Employee at any time. I can suspend access to protect the service or a site, or if these terms are not followed.'] },
      { id: 'no-warranty', heading: 'No warranty', paragraphs: ['The service is provided as is. I work to keep it reliable and secure, but I do not guarantee it will always be available or free of errors. It also relies on providers I do not control.'] },
      { id: 'limitation-of-liability', heading: 'Limitation of liability', paragraphs: ['To the extent permitted by applicable law, I am not liable for indirect damages arising from your use of the service. Nothing in these terms excludes or limits any liability that cannot be excluded or limited under the laws of Quebec.'] },
      { id: 'your-personal-information', heading: 'Your personal information', paragraphs: ['The privacy policy explains how it is handled.'] },
      { id: 'governing-law', heading: 'Governing law', paragraphs: ['These terms are governed by the laws of Quebec and the applicable laws of Canada. Subject to any rule of public order that grants you a different forum, disputes will be brought before the competent courts of the judicial district of Montreal.'] },
      { id: 'changes', heading: 'Changes', paragraphs: ['I may update these terms. The date at the top of the page shows the current version. If you keep using the service after an update, the updated terms apply to you.'] },
      { id: 'contact', heading: 'Contact', paragraphs: ['Write to contact@yesid.dev, in English, French or Spanish.'] }
    ]
  },
  es: {
    title: 'Condiciones de uso',
    intro: 'Estas condiciones se aplican al servicio de inicio de sesión y al editor de sitios de login.yesid.dev, operados por Yesid Fernando Otalora, trabajador independiente en Quebec, Canadá. Al iniciar sesión, usted las acepta.',
    updatedLabel: 'Última actualización:',
    sections: [
      { id: 'what-this-service-is', heading: 'Qué es este servicio', paragraphs: ['Permite a las personas autorizadas editar el contenido del sitio de un cliente. Cualquier acuerdo sobre la creación o el mantenimiento de un sitio es independiente y prevalece sobre estas condiciones en caso de contradicción.'] },
      { id: 'who-can-use-it', heading: 'Quién puede usarlo', paragraphs: ['Solo pueden iniciar sesión las personas añadidas por el propietario del sitio o por mí. El propietario decide quién tiene acceso a su sitio y es responsable de las personas que añade.'] },
      { id: 'your-access', heading: 'Su acceso', list: [
        'Su código es personal. No lo comparta con nadie.',
        'Use un correo electrónico al que solo usted tenga acceso.',
        'Si agrega un número de teléfono, use un número que solo usted controle.',
        'Si cree que otra persona tiene acceso a su cuenta, escriba a contact@yesid.dev de inmediato.'
      ] },
      { id: 'sms-sign-in-codes', heading: 'Códigos de inicio de sesión por mensaje de texto (opcionales)', paragraphs: ['Cuando esta opción está activada en login.yesid.dev, usted puede agregar voluntariamente un número de teléfono de América del Norte (+1) en «Mi cuenta» para recibir códigos de inicio de sesión y verificación de un solo uso por mensaje de texto de yesid.dev (login.yesid.dev), entregados mediante Telnyx.'], list: [
        'Consentimiento: solo recibe mensajes de texto si agrega su número, otorga su consentimiento y confirma el número con un código de 6 dígitos en «Mi cuenta». No se envían mensajes de marketing ni de promoción.',
        'Frecuencia de los mensajes: la frecuencia varía según sus solicitudes (un mensaje por solicitud de código de inicio de sesión o confirmación, con un límite de 3 códigos por hora y 5 por día por número).',
        'Tarifas de mensajes y datos: pueden aplicarse tarifas de mensajes y datos según su plan móvil.',
        'Baja: responda PARAR, STOP o ARRET en cualquier momento para dejar de recibir mensajes de texto, o quite su número en «Mi cuenta». Los códigos por correo y las llaves de acceso siguen funcionando.',
        'Ayuda: responda HELP para obtener ayuda o escriba a contact@yesid.dev.',
        'Operadores: los operadores móviles no son responsables de los mensajes retrasados o no entregados.'
      ] },
      { id: 'your-content', heading: 'Su contenido', paragraphs: ['El contenido de un sitio pertenece a su propietario o a quienes le otorgan sus derechos, y el propietario responde de lo que dice el sitio. Una edición guardada puede publicarse automáticamente en el sitio en pocos minutos, así que revísela antes de guardar.'] },
      { id: 'acceptable-use', heading: 'Uso aceptable', paragraphs: ['Usted acepta no:'], list: [
        'publicar contenido ilegal o engañoso, o que infrinja los derechos de otras personas;',
        'intentar eludir los límites de acceso ni llegar al sitio de otro cliente;',
        'interrumpir o sobrecargar el servicio, ni usarlo para enviar mensajes no deseados.'
      ] },
      { id: 'removing-access', heading: 'Retirada del acceso', paragraphs: ['El propietario puede quitar a un empleado en cualquier momento. Puedo suspender un acceso para proteger el servicio o un sitio, o si no se cumplen estas condiciones.'] },
      { id: 'no-warranty', heading: 'Ausencia de garantía', paragraphs: ['El servicio se ofrece tal cual. Trabajo para mantenerlo fiable y seguro, pero no garantizo que esté siempre disponible ni libre de errores. También depende de proveedores que no controlo.'] },
      { id: 'limitation-of-liability', heading: 'Limitación de responsabilidad', paragraphs: ['En la medida permitida por la ley aplicable, no soy responsable de los daños indirectos derivados del uso del servicio. Nada en estas condiciones excluye ni limita una responsabilidad que no pueda excluirse o limitarse según las leyes de Quebec.'] },
      { id: 'your-personal-information', heading: 'Su información personal', paragraphs: ['La política de privacidad explica cómo se trata.'] },
      { id: 'governing-law', heading: 'Ley aplicable', paragraphs: ['Estas condiciones se rigen por las leyes de Quebec y las leyes aplicables de Canadá. Sin perjuicio de cualquier norma de orden público que le conceda otro fuero, los litigios se someterán a los tribunales competentes del distrito judicial de Montreal.'] },
      { id: 'changes', heading: 'Cambios', paragraphs: ['Puedo actualizar estas condiciones. La fecha en la parte superior indica la versión vigente. Si sigue usando el servicio después de una actualización, se aplican las condiciones actualizadas.'] },
      { id: 'contact', heading: 'Contacto', paragraphs: ['Escriba a contact@yesid.dev, en español, francés o inglés.'] }
    ]
  }
};
