# Learning notes

A web page for reading, searching and editing notes that live in a private GitHub repository.
It has no server: `store.js` is the only file that talks to GitHub, `app.js` is the screens.

- A library is a repository with `notes/*.md`, and the pictures and other files they use in `files/`.
- Sign in with the repository name and a fine-grained access key for it ("Contents: read and write").
- Try it without GitHub: `npm run pretend -- path/to/library`
- Test it (needs Microsoft Edge): `npm install`, then `npm test`
- Check the Python examples in a library: `python test/check_notes.py path/to/library/notes`

## Backup on a Windows PC

`backup.ps1` copies a library to a normal folder, with its full history, and warns when that has not worked for 3 days.
Its first lines say how to set it up. The copy is an ordinary Git folder, so in that folder:

- See which notes were deleted, and in which version: `git log --diff-filter=D --name-only --oneline -- notes`
- Bring one back as a file: `git show VERSION~1:notes/NAME.md > NAME.md`, then use "Start from a .md file" in the app
- Undo changes made by hand in the folder: `git checkout -- .`

`vendor/` holds unchanged copies of marked, DOMPurify and KaTeX; their licences are in `vendor/LICENSES.txt`.
To update one, change its version in `package.json`, run `npm install`, copy the file over and run the tests.
