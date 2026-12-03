# Textbook PDFs

Put PDF files that you are allowed to host in this folder, then list each one in `manifest.json`.

Example manifest entry:

```json
{
  "id": "biology-unit-1",
  "title": "Biology — Unit 1",
  "subject": "Biology",
  "file": "biology-unit-1.pdf"
}
```

`id` must be unique and use lowercase letters, numbers, and hyphens. `file` must be a PDF filename in this folder (not a path). The file is publicly reachable if this folder is deployed as a normal public static directory. Do not put private or restricted textbooks here unless your school has explicitly authorized that hosting and access model.
