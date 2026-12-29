/** Shown on the Version history page under "App updates". Add new releases at the top. */
export const RELEASES: { version: string; title: string; changes: { kind: 'New' | 'Fixed' | 'Changed' | 'Removed'; text: string }[] }[] = [
  {
    version: '2.0', title: 'Temporary server storage and version history',
    changes: [
      { kind: 'New', text: 'PDFs upload to the server for editing, up to 500 MB each.' },
      { kind: 'New', text: 'A PDF and all of its versions are deleted after 30 minutes without activity on it.' },
      { kind: 'New', text: 'Every change is saved as a version that can be viewed, downloaded or restored.' },
      { kind: 'New', text: 'The original and the edited PDF can be downloaded from the file list and from every tool.' },
      { kind: 'New', text: 'Marks can be moved, resized, retyped and undone before saving. X marks and white-out were added.' },
      { kind: 'New', text: 'Password-protected PDFs can be unlocked, and locked copies open in any PDF reader.' },
      { kind: 'Fixed', text: 'Redaction blacked out the wrong part of the page, mirrored top to bottom. Files redacted with version 1.0 must be redacted again.' },
      { kind: 'Fixed', text: 'Hidden details such as XMP metadata and attachments stayed in saved files.' },
      { kind: 'Fixed', text: 'Saving a check mark failed.' },
      { kind: 'Fixed', text: 'Compressed and redacted pages came out at the wrong paper size.' },
      { kind: 'Fixed', text: 'Marks landed in the wrong place on rotated pages.' },
      { kind: 'Fixed', text: 'OCR loaded its files from another website. They now come with the app.' },
      { kind: 'Fixed', text: 'The PDF viewer was updated to close a security hole with malicious PDFs.' },
      { kind: 'Changed', text: 'The timer applies to each PDF separately and replaces the 15 minute timer for the whole page.' },
      { kind: 'Removed', text: 'The .philock file format. Use a password copy instead.' },
    ],
  },
  {
    version: '1.0', title: 'First version',
    changes: [{ kind: 'New', text: 'Merge, split, organize, compress, convert, annotate, redact, watermark, flatten and OCR, all inside the browser tab.' }],
  },
];
