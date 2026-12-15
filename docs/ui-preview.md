# DNT workspace UI preview

The preview covers the project sidebar, work board, work-item dialog, Planning, Dependency View, documentation, administration, sign-in, public docs, and empty states. It uses DNT’s existing logo and follows the browser’s light and dark preference.

- The sidebar puts project switching and project sections first. The mobile disclosure keeps the switcher available and opens the full navigation on demand.
- The board uses icons, text, and color to distinguish states. Cards emphasize the task title, parent epic, due date, and assignment. Columns wrap on tablets and stack on phones.
- The work-item dialog leads with the task title and ID. State and Save stay in the header while the description, details, comments, and history scroll.
- Planning groups work by initiative and epic. You can expand a branch, follow a work item into its details, or search by title or ID while keeping its parent groups in view.
- Dependency View shows active prerequisites in a scrollable diagram and a list. The labels identify upstream risks and prerequisites whose states are unavailable.
- Documentation pairs the page tree with a reading pane and groups revision and sharing controls above the document. On phones, Pages and Sharing open on demand.
- Project members, Cognito groups, Slack channels, repositories, activity, and bot settings use the same panel styling. The activity feed shows document titles and repository names when available in the audit record.
- Sign-in and public pages share the workspace branding. Public pages use the same reading width and Markdown styles as project documentation.
- Empty views distinguish a new project or guide from a search with no results. They show creation actions when the current role can use them.

UI UX Pro Max informed the flat surfaces, Inter typography, responsive layout, and focus treatment. The app uses DNT’s semantic CSS properties for foregrounds, surfaces, and work-item states. [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)

Follow the [local development instructions](../README.md#run-locally) to try the redesign in a fresh checkout. The review links below use the sample workspaces in the preview checkout. To reopen those fixtures, use their local data directory.

```sh
DNT_LOCAL_DIRECTORY=.local/ui-preview npm run dev
```

Open the [work board](http://127.0.0.1:5173/) or the [onboarding task](http://127.0.0.1:5173/t/ATLAS-6). In Atlas Workspace, open Planning to inspect the Launch Atlas initiative. Open Dependency View to follow the onboarding and release prerequisites. Choose Documentation and open the Atlas workspace handbook to inspect the page tree and revision picker. Use Members, Activity, Repos, or Bots to review the admin screens. The sample data lives in this checkout’s ignored `.local/ui-preview` directory.

Switch to **Field Notes** to review the empty board, hierarchy, guide, repository registry, and Dependency View. The [signed-out preview](http://127.0.0.1:5174/) serves the local production build and hands off to the sample workspace when you click sign in. It also renders the sample public guide using the workspace’s public document API.
