// This is the entry point of the React application. It imports necessary modules and renders the main App component into the DOM. the StrictMode is used to highlight potential problems in the application during development. The createRoot method from react-dom/client is used to create a root for rendering the App component, which is then rendered inside the element with the id 'root'.
// The index.css file is imported to apply global styles to the application. The App component is imported from the App.jsx file, which contains the main structure and logic of the application.
// The index.css file has been removed from the project, so the import statement for it should be removed as well to avoid errors

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// import './index.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
