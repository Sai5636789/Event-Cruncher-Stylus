import React from 'react';
import appConfig from './config/appConfig';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import TDPLandingPage from './TDPLandingPage';
import SpeechActsImport from './speechActs/SpeechActsImport';
import DisplayPage from './DisplayPage';
import WorkspaceAccess from './WorkspaceAccess';
import LandingPage from './LandingPage';
import Root from './Root';
import BinaryLevel from './levels/BinaryLevel';
import TetrahedralLevel from './levels/TetrahedralLevel';
import Cosmos from './levels/Cosmos';
import CubicLevel from './levels/CubicLevel';
import Navigator from './levels/Navigator';
import UnderTheHood from './project/UnderTheHood';
import './App.css';
import './i18n';


function WorkspaceRedirect() {
  const { hash } = useLocation();
  const destination = hash.includes('speech-acts=')
    ? '/speech-acts/import' + hash
    : '/levels/cosmos';
  return <Navigate to={destination} replace />;
}

function LegacyEcsRedirect() {
  const { pathname, search, hash, state } = useLocation();
  const destination = pathname === '/ecs' || pathname === '/ecs/'
    ? '/start'
    : pathname.slice(4);
  return <Navigate to={{ pathname: destination, search, hash }} state={state} replace />;
}

// Locally, port 3000 is ECS and port 3003 the landing page (see config/appConfig.js). A root link with a query
// (a sign-in return link, ?next=...) always shows the landing page, which handles it.
function RootPage() {
  const { search } = useLocation();
  if (appConfig.ROOT_OPENS_ECS && !search) return <Navigate to="/start" replace />;
  return <WorkspaceAccess showDrafts={false}><TDPLandingPage /></WorkspaceAccess>;
}

function App() {
  return (
    <Router>
      <div className="App">
        {/* Routes */}
        <Routes>
          {/* The one sign-in: the landing page is behind it, and ECS and Grammar Cruncher share the account. */}
          <Route path="/" element={<RootPage />} />
          <Route path="/admin" element={<UnderTheHood />} />

          {/* Canonical app URLs have no /ecs prefix. */}
          <Route path="/start" element={<DisplayPage />} />
          <Route path="/speech-acts/import" element={<WorkspaceAccess><SpeechActsImport /></WorkspaceAccess>} />
          <Route path="/ecs/*" element={<LegacyEcsRedirect />} />
          <Route path="/landing-page" element={<LandingPage />} />
          <Route
  path="/login"
  element={<WorkspaceRedirect />}
/>
          <Route path="/create-account" element={<WorkspaceRedirect />} />
          <Route path="/root" element={<WorkspaceAccess><Root /></WorkspaceAccess>} />
          <Route path="/levels/BinaryLevel" element={<WorkspaceAccess><BinaryLevel /></WorkspaceAccess>} />
          <Route path="/levels/TetrahedralLevel" element={<WorkspaceAccess><TetrahedralLevel /></WorkspaceAccess>} />
          <Route path="/levels/cosmos" element={<WorkspaceAccess><Cosmos /></WorkspaceAccess>} />
          <Route path="/levels/CubicLevel" element={<WorkspaceAccess><CubicLevel /></WorkspaceAccess>} />
          <Route path="/levels/Navigator" element={<WorkspaceAccess><Navigator /></WorkspaceAccess>} />
          {/* End Routes */}
        </Routes>
      </div>
    </Router>
  );
}

export default App;
