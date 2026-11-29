import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import "./styles.css";
import { ToastProvider } from "./components/ui";
import Landing from "./pages/Landing";
import GuestPicker from "./pages/GuestPicker";
import GuestPage from "./pages/GuestPage";
import Login from "./pages/Login";
import OpsShell from "./pages/ops/Shell";
import Cases from "./pages/ops/Cases";
import Board from "./pages/ops/Board";
import Radar from "./pages/ops/Radar";
import Playbook from "./pages/ops/Playbook";
import Replay from "./pages/ops/Replay";
import Field from "./pages/ops/Field";
import Insights from "./pages/ops/Insights";
import Live from "./pages/Live";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ToastProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/guest" element={<GuestPicker />} />
          <Route path="/guest/:rsv" element={<GuestPage />} />
          <Route path="/login" element={<Login />} />
          <Route path="/live" element={<Live />} />
          <Route path="/ops" element={<OpsShell />}>
            <Route index element={<Cases />} />
            <Route path="case/:id" element={<Cases />} />
            <Route path="board" element={<Board />} />
            <Route path="radar" element={<Radar />} />
            <Route path="playbook" element={<Playbook />} />
            <Route path="replay" element={<Replay />} />
            <Route path="field" element={<Field />} />
            <Route path="insights" element={<Insights />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ToastProvider>
  </React.StrictMode>,
);
