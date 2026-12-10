Turn data, proposals, and workflows into interactive cards in DeepSeek Harness conversations.

### Trigger modes

- **Manual** (default). Include `请用交互视图` in a message to request an interactive view.
  You can change the trigger phrase in the settings below.
- **Auto**. Let the assistant choose when a view fits a subsequent message.
- **Pause injection**. Stop providing view instructions to the assistant until you resume.

Use 18 client-side components including form controls, metrics, tables, charts, and workflow diagrams.
Action buttons start follow-ups that require your confirmation and preserve the composer draft.

### Security and privacy

Views render from declarative data and reject arbitrary HTML, SVG, and scripts.
Control interactions run entirely in the browser without external requests.
Interaction state is stored in local IndexedDB and can be cleared in the settings below.
