import React, { Component } from 'react';
import Board from './Board';
import VisualizationDrill from './VisualizationDrill';
import Settings from './Settings';
import TopNav from './TopNav';
import SEO from './SEO';
import { DEFAULT_THEME } from '../theme/boardThemes';
import './Board.css';
import './Practice.css';

const calcWidth = ({ screenWidth, screenHeight }) => {
  const main = document.querySelector(".workspace-main");
  const available = main ? main.clientWidth : (screenWidth || screenHeight);
  // Keep the original compact sizing on mobile and tablets.
  const desktop = (screenWidth || window.innerWidth) > 1100;
  const height = window.innerHeight || screenHeight;
  const maxBoard = desktop ? Math.min(height - 175, available - ((screenWidth || window.innerWidth) >= 1700 ? 490 : (screenWidth || window.innerWidth) >= 1500 ? 460 : 380) - 82, (screenWidth || window.innerWidth) - 520) : Math.min(available - 32, 500);
  return desktop ? Math.max(260, Math.floor(maxBoard)) : Math.max(8, Math.floor(Math.max(8, maxBoard) / 8) * 8);
}

class Practice extends Component {
  constructor(props) {
    super(props);
    
    const settings = this.loadSettings();
    
    this.state = {
      mode: new URLSearchParams(props.location?.search || '').get('exercise') === 'coordinates' ? 'coordinates' : 'notation',
      orientation: 'white',
      showNotation: false,
      disableSettings: false,
      boardTheme: settings.boardTheme || DEFAULT_THEME
    }
  }
  
  loadSettings = () => {
    const defaults = { 
      showConfetti: true, 
      playSounds: true,
      boardTheme: DEFAULT_THEME 
    };
    try {
      const raw = window.localStorage.getItem("notation_trainer_opening_settings_v1");
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return defaults;
      return {
        showConfetti: parsed.showConfetti !== false,
        playSounds: parsed.playSounds !== false,
        boardTheme: parsed.boardTheme || DEFAULT_THEME
      };
    } catch (_) {
      return defaults;
    }
  };

  callbackSettings = (orientation, showNotation) => {
    this.setState({
      orientation: orientation,
      showNotation: showNotation
    });
  }

  callbackDisableSettings = (disableSettings) => {
    this.setState({
      disableSettings: disableSettings
    });
  }

  render() {
    return (
      <div className="page-dark notation-practice-page">
        <SEO
          title="Chess Notation Practice | ChessDrills"
          description="Practice chess notation and board coordinates to become more comfortable reading moves."
          canonical="https://chessdrills.net/practice"
          image="https://chessdrills.net/logo512.png"
        />
        <TopNav active="about" title="Chess Notation Drills" />
        <div className="page-body">
          <h1 className="notation-panel-title">Notation Practice</h1>
          <label className="notation-mode">
            <span>Exercise</span>
            <select value={this.state.mode} onChange={event => this.setState({ mode: event.target.value, disableSettings: false })}>
              <option value="notation">Notation Practice</option>
              <option value="coordinates">Find the Square</option>
              <option value="colors">Square Colors</option>
              <option value="knight">Knight Moves</option>
              <option value="bishop">Bishop Diagonals</option>
              <option value="rook">Rook Moves</option>
            </select>
          </label>
          {this.state.mode === 'notation' ? (
          <Board
            callbackDisableSettings={this.callbackDisableSettings}
            orientation={this.state.orientation}
            showNotation={this.state.showNotation}
            calcWidth={calcWidth}
            timed={false}
            boardTheme={this.state.boardTheme}
          />
          ) : (
            <VisualizationDrill
              key={this.state.mode}
              mode={this.state.mode}
              orientation={this.state.orientation}
              showNotation={this.state.showNotation}
              calcWidth={calcWidth}
              boardTheme={this.state.boardTheme}
            />
          )}



          <Settings
            callbackSettings={this.callbackSettings}
            style={{ marginTop: 4 }}
            disabled={this.state.disableSettings}
          />
        </div>
      </div>
    );
  }
}

export default Practice;
