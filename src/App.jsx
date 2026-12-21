import { Suspense, lazy, useEffect, useState } from "react";
import { BrowserRouter } from "react-router-dom";

import {
  About,
  Contact,
  Experience,
  Footer,
  Hero,
  Navbar,
  Recognition,
  StarsCanvas,
  Tech,
  Works,
} from "./components";

/** A separate chunk: the page never waits for the chat, and if the chunk fails
 *  to load the page carries on without it. */
const ChatWidget = lazy(() =>
  import("./components/chat/ChatWidget").catch(() => ({
    default: () => null,
  })),
);

const App = () => {
  const [loaded, setLoaded] = useState(document.readyState === "complete");

  useEffect(() => {
    const onLoad = () => setLoaded(true);
    window.addEventListener("load", onLoad);
    return () => window.removeEventListener("load", onLoad);
  }, []);

  return (
    <BrowserRouter>
      {/* Clipped because sections wait off to the right before sliding in,
          which would widen the page on phones and push the menu off screen. */}
      <div className="relative z-0 overflow-x-clip bg-primary">
        <div className="bg-hero-pattern bg-cover">
          <Navbar />
          <Hero />
        </div>
        <About />
        <Experience />
        <Tech />
        <Works />
        <Recognition />
        <div className="relative z-0">
          <Contact />
          <StarsCanvas />
        </div>
        <Footer />
      </div>
      {loaded && import.meta.env.VITE_CHAT_API_URL && (
        <Suspense fallback={null}>
          <ChatWidget />
        </Suspense>
      )}
    </BrowserRouter>
  );
};

export default App;
