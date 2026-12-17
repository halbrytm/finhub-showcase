// Tailwind CSS v4 runs as a PostCSS plugin under Next.js. Theme tokens live in
// src/app/globals.css (`@theme`), not in a JS config file.
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

export default config;
