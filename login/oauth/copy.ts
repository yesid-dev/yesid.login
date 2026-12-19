import type { Locale } from '../copy.ts';

/** The consent screen an AI app sends a Member to, and Site settings' list of connected apps. Keep FR, EN and ES in step. */
export const consentCopy = {
  fr: {
    title: 'Connecter une application d’IA', loading: 'Vérification de la demande…',
    lead: '{app} demande l’accès au contenu de {site}.', host: 'Adresse de l’application : {host}', account: 'Connecté avec {email}',
    canRead: 'Lire le contenu du site : pages, entrées et noms des images.',
    writeLabel: 'Permettre aussi de modifier le contenu', writeOn: 'Permis', writeOff: 'Non permis',
    writeHint: 'L’application pourra modifier les textes et choisir des images déjà en ligne. Chaque modification est publiée sur le site comme si vous l’aviez faite.',
    never: 'Elle ne pourra jamais gérer les personnes, vos façons de vous connecter ni le site lui-même.',
    later: 'Cet accès dure au plus 180 jours. Vous pouvez la déconnecter en tout temps depuis les paramètres du site.',
    allow: 'Autoriser', deny: 'Refuser', working: 'Envoi…', leaving: 'Retour à {app}…',
    invalid: 'Cette demande d’accès n’est pas valide. Recommencez depuis votre application d’IA.',
    failed: 'Impossible de traiter cette demande. Réessayez.', rate: 'Trop de demandes. Réessayez plus tard.',
    noAccess: 'Votre compte n’a pas accès à ce site.', sessionEnded: 'Votre connexion a pris fin. Connectez-vous de nouveau.',
    signIn: 'Me connecter', retry: 'Réessayer', changed: 'Les détails de cette application ont changé. Vérifiez-les de nouveau avant d’autoriser.'
  },
  en: {
    title: 'Connect an AI app', loading: 'Checking the request…',
    lead: '{app} is asking for access to the content of {site}.', host: 'App address: {host}', account: 'Signed in as {email}',
    canRead: 'Read the site’s content: pages, entries and image names.',
    writeLabel: 'Also allow it to change content', writeOn: 'Allowed', writeOff: 'Not allowed',
    writeHint: 'The app will be able to change text and pick images already on the site. Each change is published on the site as your own edit.',
    never: 'It can never manage people, your sign-in methods or the site itself.',
    later: 'Access lasts 180 days at most. You can disconnect it at any time from site settings.',
    allow: 'Allow', deny: 'Deny', working: 'Sending…', leaving: 'Returning to {app}…',
    invalid: 'This connection request is not valid. Start again from your AI app.',
    failed: 'We could not process this request. Try again.', rate: 'Too many requests. Try again later.',
    noAccess: 'Your account does not have access to this site.', sessionEnded: 'Your sign-in has ended. Sign in again.',
    signIn: 'Sign in', retry: 'Try again', changed: 'This app’s details changed. Check them again before you allow it.'
  },
  es: {
    title: 'Conectar una aplicación de IA', loading: 'Verificando la solicitud…',
    lead: '{app} pide acceso al contenido de {site}.', host: 'Dirección de la aplicación: {host}', account: 'Sesión iniciada con {email}',
    canRead: 'Leer el contenido del sitio: páginas, entradas y nombres de imágenes.',
    writeLabel: 'Permitir también cambiar el contenido', writeOn: 'Permitido', writeOff: 'No permitido',
    writeHint: 'La aplicación podrá cambiar textos y elegir imágenes que ya están en el sitio. Cada cambio se publica en el sitio como una edición tuya.',
    never: 'Nunca podrá gestionar personas, tus formas de iniciar sesión ni el sitio en sí.',
    later: 'El acceso dura como máximo 180 días. Puedes desconectarla en cualquier momento desde la configuración del sitio.',
    allow: 'Permitir', deny: 'Rechazar', working: 'Enviando…', leaving: 'Volviendo a {app}…',
    invalid: 'Esta solicitud de conexión no es válida. Empieza de nuevo desde tu aplicación de IA.',
    failed: 'No pudimos procesar esta solicitud. Inténtalo de nuevo.', rate: 'Demasiadas solicitudes. Inténtalo más tarde.',
    noAccess: 'Tu cuenta no tiene acceso a este sitio.', sessionEnded: 'Tu sesión ha terminado. Inicia sesión de nuevo.',
    signIn: 'Iniciar sesión', retry: 'Intentar de nuevo', changed: 'Los datos de esta aplicación cambiaron. Revísalos de nuevo antes de permitirla.'
  }
} satisfies Record<Locale, Record<string, string>>;

export const connectionsCopy = {
  fr: {
    heading: 'Applications d’IA connectées', lead: 'Chacune agit en votre nom sur ce site seulement. La déconnecter met fin à son accès aussitôt, et cet accès dure au plus 180 jours.',
    endpointLabel: 'Adresse du serveur MCP', endpointHint: 'Dans les paramètres de votre application d’IA, ajoutez un connecteur personnalisé, collez cette adresse, puis connectez-vous pour autoriser l’accès.',
    copyEndpoint: 'Copier l’adresse', copiedEndpoint: 'Adresse copiée', copyFailed: 'Impossible de copier. Sélectionnez l’adresse ci-dessus.',
    helpPrompt: 'Des questions ?', helpLink: 'Je vous aide avec plaisir :)',
    none: 'Aucune application d’IA n’est connectée à ce site.',
    read: 'Lecture', write: 'Lecture et modification',
    connectedOn: 'Connectée le {date}', lastUsed: 'utilisée le {date}', neverUsed: 'jamais utilisée',
    disconnect: 'Déconnecter', disconnectLabel: 'Déconnecter {name}', disconnected: '{name} est déconnectée.',
    loadFailed: 'Impossible de charger les applications connectées. Réessayez.', revokeFailed: 'Impossible de déconnecter cette application. Réessayez.', retry: 'Réessayer'
  },
  en: {
    heading: 'Connected AI apps', lead: 'Each one acts for you on this site only. Disconnecting one ends its access at once, and access lasts 180 days at most.',
    endpointLabel: 'MCP server address', endpointHint: 'In your AI app’s Settings, add a custom connector, paste this address, then sign in to allow access.',
    copyEndpoint: 'Copy address', copiedEndpoint: 'Address copied', copyFailed: 'Could not copy. Select the address above.',
    helpPrompt: 'Questions?', helpLink: 'Happy to help :)',
    none: 'No AI app is connected to this site.',
    read: 'Read', write: 'Read and change',
    connectedOn: 'Connected on {date}', lastUsed: 'last used on {date}', neverUsed: 'never used',
    disconnect: 'Disconnect', disconnectLabel: 'Disconnect {name}', disconnected: '{name} is disconnected.',
    loadFailed: 'We could not load connected apps. Try again.', revokeFailed: 'We could not disconnect this app. Try again.', retry: 'Try again'
  },
  es: {
    heading: 'Aplicaciones de IA conectadas', lead: 'Cada una actúa en tu nombre solo en este sitio. Desconectarla termina su acceso al instante, y ese acceso dura como máximo 180 días.',
    endpointLabel: 'Dirección del servidor MCP', endpointHint: 'En la configuración de tu aplicación de IA, agrega un conector personalizado, pega esta dirección e inicia sesión para permitir el acceso.',
    copyEndpoint: 'Copiar la dirección', copiedEndpoint: 'Dirección copiada', copyFailed: 'No se pudo copiar. Selecciona la dirección de arriba.',
    helpPrompt: '¿Preguntas?', helpLink: 'Con gusto te ayudo :)',
    none: 'Ninguna aplicación de IA está conectada a este sitio.',
    read: 'Lectura', write: 'Lectura y cambios',
    connectedOn: 'Conectada el {date}', lastUsed: 'usada el {date}', neverUsed: 'nunca usada',
    disconnect: 'Desconectar', disconnectLabel: 'Desconectar {name}', disconnected: '{name} está desconectada.',
    loadFailed: 'No pudimos cargar las aplicaciones conectadas. Inténtalo de nuevo.', revokeFailed: 'No pudimos desconectar esta aplicación. Inténtalo de nuevo.', retry: 'Intentar de nuevo'
  }
} satisfies Record<Locale, Record<string, string>>;
