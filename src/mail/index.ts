export { alertFailure, deliverMail, type AlertKind } from './internal/alerts.ts';
export {
  emailLanguage,
  emailTheme,
  passcodeEmail,
  welcomeEmail,
  emailChangedEmail,
  securityNoticeEmail,
  connectionNoticeEmail,
  ownerNoticeEmail,
  type EmailTheme,
  type EmailLanguage,
  type CodePurpose,
  type Email,
  type MailPayload,
  type SecurityNotice
} from './internal/email.ts';
