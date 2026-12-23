# Portfolio Website

My personal portfolio website — visit [kerilpatel.com](https://www.kerilpatel.com)

A single-page site covering who I am, my experience, skills, certifications, achievements, projects, and testimonials, with a contact form at the end.

## Tech Stack

- **React 18** + **Vite**
- **Tailwind CSS** for styling
- **Framer Motion** for animations
- **Three.js** (react-three-fiber) for the 3D hero and stars background

## Chat assistant

The chat in the bottom-right corner answers questions about my work. It lives in `src/components/chat` and `src/utils/chat.js`, loads as its own chunk after the page, and talks to a separate API: [portfolio-ai-chatbot](https://github.com/kerilpatel/portfolio-ai-chatbot).

- **Configuration:** `VITE_CHAT_API_URL` is the API's base URL. Without it the site builds with no chat. See `.env.example`.
- **Allowed origins:** the API answers only the origins in its `ALLOWED_ORIGIN` setting, which includes `http://localhost:5173`. A Static Web Apps preview build has its own hostname, so its chat shows the "Email Keril" fallback unless that hostname is added.
- **Content Security Policy:** `public/staticwebapp.config.json` lists every host the site may load from or call. A new API URL, font or embed has to be added there too, or the browser blocks it. `npm run dev` and `npm run preview` do not apply the policy.
- **Ratings:** each finished answer has 👍/👎. A vote sends only the reply's id and the rating to the API's `/api/feedback`, never the question or answer, and a `chat_feedback` event (the rating only) to GA.
- **Tests:** `npm test` covers the API client: streaming, failures, history limits and Markdown.
