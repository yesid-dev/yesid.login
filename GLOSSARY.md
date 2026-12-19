# yesid.login

The hosted sign-in and editing service behind `login.yesid.dev`. It lets the people of each Client edit their Site's content, and nothing else.

## Service

**Login**:
The hosted service at `login.yesid.dev`. It covers sign-in, the Editor, saving content to GitHub and People. It never builds, publishes or hosts a Site.
_Avoid_: plugin, login package, Login Site

**Operator**:
yesid.dev, which runs Login and every Site's repository. The Operator is not a Role.
_Avoid_: admin, super-user

**Editor**:
The content editor a Member opens for one Site in Login.
_Avoid_: CMS, admin

**Connected app**:
An AI app a Member allowed, through Login, to read one Site's Content files, and to change them if the Member chose so. The Member can disconnect it in Site settings at any time.
_Avoid_: integration, OAuth client, token, connection ("connexion" means sign-in in French copy)

## Sites and people

**Client**:
The person or organization a Site is made for, paid or not. A friend is a Client.
_Avoid_: friend, customer, tenant

**Site**:
One Client website, known to Login by its slug, with exactly one repository and branch.
_Avoid_: project, tenant, app

**Sandbox Site**:
A Site that holds only test content, owned by the Operator, used to check Login after a release.
_Avoid_: test client, demo site

**Retired slug**:
The slug of a Site that has left Login. It is never given to another Site.

**Offboarding**:
A Client leaving Login: their repository goes back to them or is archived, and their Site is removed.
_Avoid_: deletion, churn

**Member**:
A person who holds a Role on a Site.
_Avoid_: user, account, editor

**Role**:
What a Member is on a Site: Owner, IT or Employee. Every Role may edit content.

**Owner**:
The Client's lead person on a Site.

**IT**:
The Member who looks after a Site technically for the Client.

**Employee**:
A Member invited by an Owner or IT, whose access starts as a pending invitation.

**People**:
The part of Login where an Owner or IT manages a Site's Employees.

## Sign-in

**Sign-in method**:
How a person proves who they are to Login: a code by email, or a passkey. Methods belong to the person, not to a Site, so one method serves every Site and every yesid.dev service that signs in through Login.
_Avoid_: factor, credential (in interface copy)

**Passkey**:
A sign-in method kept on the person's device or in their password manager and bound to Login's exact host. Login keeps only its public key.
_Avoid_: security key, WebAuthn credential (in interface copy)

**Confirmation**:
A fresh code that lets one session change sign-in methods for ten minutes: from the person's current address, or from their authenticator app once two-step verification is on.
_Avoid_: step-up, sudo mode, re-authentication (in interface copy)

**Two-step verification**:
An optional second step after a code or a password: a code from an authenticator app, or a one-time recovery code. A passkey needs no second step.
_Avoid_: 2FA, MFA, TOTP (in interface copy)

**Recovery code**:
One of ten one-time codes shown once when two-step verification is turned on, for when the app is unavailable.
_Avoid_: backup code

**Password**:
An optional sign-in method a person may add on Account. Never offered at first sign-in, and never needed.

**SMS code**:
An optional 6-digit sign-in code sent by text message to a `+1` North American number a person adds on Account. Off until the Operator turns it on, and never needed.

## Content

**Content file**:
A file in a Site's repository that Login lets Members read and change. One set of rules defines Content files for every Site.
_Avoid_: content path, allowed file
