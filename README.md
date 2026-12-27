# Learning notes

A web page for reading, searching and editing notes that live in a private GitHub repository.
It has no server: `store.js` is the only file that talks to GitHub, `app.js` is the screens.

- A library is a repository with `notes/*.md` and the pictures they use in `files/`.
- Sign in with the repository name and a fine-grained access key for it ("Contents: read and write").
- Try it without GitHub: `npm run pretend -- path/to/library`
- Test it (needs Microsoft Edge): `npm install`, then `npm test`
- Check the Python examples in a library: `python test/check_notes.py path/to/library/notes`

`vendor/` holds unchanged copies of marked, DOMPurify and KaTeX; their licences are in `vendor/LICENSES.txt`.
To update one, change its version in `package.json`, run `npm install`, copy the file over and run the tests.
