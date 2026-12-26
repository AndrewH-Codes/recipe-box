# Recipe box

A recipe app that needs no account. People can type recipes in or scan a photo of one, sort them A to Z, and search by ingredient. Recipes are saved in each person's own browser, and the app can be installed to a computer or phone.

## Putting it online with GitHub Pages (free)

1. Sign in at github.com and click **New repository**. Name it `recipe-box`, set it to **Public**, and click **Create repository**.
2. On the new repository's page, click **uploading an existing file**. Drag in every file from this folder, then click **Commit changes**.
3. Open **Settings**, then **Pages**. Under **Branch**, pick `main` and `/ (root)`, then click **Save**.
4. After a minute or two the app is live at `https://YOUR-USERNAME.github.io/recipe-box/`. Share that link.

To update the app later, upload the changed files the same way. People get the new version the next time they open it.

## Files

- `index.html`: the page and its styles
- `app.js`: everything the app does: saving, search, photo reading, backup
- `sw.js`: lets the app open offline and be installed
- `manifest.webmanifest` and the `icon` files: the app's name and icons when installed

## Accounts and syncing (optional)

Sign-in and syncing use Google Firebase's free plan. Until `firebase-config.js` has settings, the app works without accounts and the Sign in button stays hidden.

1. Go to https://console.firebase.google.com and create a project (Google Analytics can be off).
2. **Authentication** > **Get started** > **Sign-in method**: turn on **Email/Password** and **Google**.
3. **Authentication** > **Settings** > **Authorized domains**: add `andrewh-codes.github.io`.
4. **Firestore Database** > **Create database** > **production mode**. In its **Rules** tab, paste the contents of `firestore.rules` and click **Publish**.
5. **Project settings** (gear icon) > **Your apps** > the web icon `</>`: register an app, copy the `firebaseConfig` object, and paste it into `firebase-config.js` in place of `null`.

- `sync.js`: sign-in, syncing and account deletion
- `firestore.rules`: security rules that keep each person's recipes private
- `privacy.html`: what the app stores and how to delete it
