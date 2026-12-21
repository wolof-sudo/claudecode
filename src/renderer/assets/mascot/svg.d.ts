// Vite's ?raw import: the file's text as a string (used for the mascot SVGs).
declare module '*.svg?raw' {
  const markup: string;
  export default markup;
}
