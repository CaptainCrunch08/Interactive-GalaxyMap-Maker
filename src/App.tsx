import { AppRouter } from "./components/app/AppRouter";
import { CloudBootstrap } from "./components/CloudBootstrap";

function App() {
  return (
    <CloudBootstrap>
      <AppRouter />
    </CloudBootstrap>
  );
}

export default App;
