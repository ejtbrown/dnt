
## OAuth agent secrets

Use an independent login on each device. Run `dnt secrets enroll --project PT --label linux-dev` and compare the full fingerprint in the web Secrets dropdown before granting access. A new login requires a new grant.

After an administrator explicitly enables raw read and model visibility, run `dnt secrets exec --project PT --secret stripe-sandbox -- npm run test:stripe` with a trusted command. Fields become DNT_SECRET_ plus the uppercase field name with punctuation replaced by underscores. Collisions fail closed. On Windows use the executable directly. The child and its descendants have raw access and can print or export values. Use only trusted code. The CLI does not write values to disk or add them to command arguments. Use list_granted_secrets to discover UUIDs when names are ambiguous.
