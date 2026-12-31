// 1v1 race rooms in Firebase Realtime Database: /rooms/{code}.

const MP_PHASE = {
  IDLE: 'idle',
  LOBBY: 'lobby',
  SCRAMBLING: 'scrambling',
  PLAYING: 'playing',
  FINISHED: 'finished',
};

function mpFormatTime( ms ) {

  const tenths = Math.max( 0, Math.round( ms / 100 ) );
  const minutes = Math.floor( tenths / 600 );
  const seconds = ( tenths % 600 ) / 10;

  return minutes + ':' + seconds.toFixed( 1 ).padStart( 4, '0' );

}

class MpGame {

  constructor( game ) {

    this.game = game;

    this.db = null;
    this.roomCode = '';
    this.role = '';
    this.roomRef = null;
    this.presenceRef = null;
    this.room = null;
    this.listener = null;

    this.phase = MP_PHASE.IDLE;
    this.connecting = false;
    this.activeScramble = '';
    this.scrambleMarked = '';
    this.localTime = 0;
    this.startTimer = null;

    this.dom = {
      panel: document.querySelector( '.mp' ),
      code: document.querySelector( '.mp__code' ),
      status: document.querySelector( '.mp__status' ),
      join: document.querySelector( '.mp__join' ),
      input: document.querySelector( '.mp__input' ),
      connect: document.querySelector( '.mp__connect' ),
      ready: document.querySelector( '.mp__ready' ),
      leave: document.querySelector( '.mp__leave' ),
      opponent: document.querySelector( '.mp__opponent' ),
      opponentMoves: document.querySelector( '.mp__opponent-moves' ),
      result: document.querySelector( '.mp__result' ),
      me: document.querySelector( '.mp__me' ),
      op: document.querySelector( '.mp__op' ),
      outcome: document.querySelector( '.mp__outcome' ),
      rematch: document.querySelector( '.mp__rematch' ),
    };

    this.opponentView = new OpponentView( game, document.querySelector( '.mp__canvas' ) );

    this.initFirebase();
    this.bindUi();

  }

  initFirebase() {

    const config = window.firebaseConfig;

    if ( typeof firebase === 'undefined' || ! config || ! config.databaseURL ) return;

    if ( ! firebase.apps.length ) firebase.initializeApp( config );

    this.db = firebase.database();

  }

  bindUi() {

    const hostButton = document.querySelector( '.btn--mp' );
    const joinButton = document.querySelector( '.btn--join' );

    if ( hostButton ) hostButton.addEventListener( 'click', event => {

      event.stopPropagation();
      this.openHost();

    }, false );

    if ( joinButton ) joinButton.addEventListener( 'click', event => {

      event.stopPropagation();
      this.openJoin();

    }, false );

    if ( this.dom.connect ) this.dom.connect.addEventListener( 'click', event => {

      event.stopPropagation();
      this.joinRoom( this.dom.input ? this.dom.input.value : '' );

    }, false );

    if ( this.dom.input ) this.dom.input.addEventListener( 'keydown', event => {

      if ( event.key !== 'Enter' ) return;

      event.preventDefault();
      this.joinRoom( this.dom.input.value );

    }, false );

    if ( this.dom.ready ) this.dom.ready.addEventListener( 'click', event => {

      event.stopPropagation();
      this.toggleReady();

    }, false );

    if ( this.dom.rematch ) this.dom.rematch.addEventListener( 'click', event => {

      event.stopPropagation();
      this.rematch();

    }, false );

    if ( this.dom.leave ) this.dom.leave.addEventListener( 'click', event => {

      event.stopPropagation();
      this.leave();

    }, false );

  }

  openHost() {

    if ( this.roomRef || this.connecting ) return;

    this.openPanel();
    this.setCode( '' );
    if ( this.dom.join ) this.dom.join.hidden = true;
    if ( this.dom.ready ) this.dom.ready.hidden = true;
    if ( this.dom.opponent ) this.dom.opponent.hidden = true;
    this.hideResult();

    if ( ! this.db ) {
      this.setStatus( 'Firebase is not configured. Fill js/firebase-config.js first.', 'error' );
      return;
    }

    this.setStatus( 'Creating a room…' );
    this.createRoom();

  }

  openJoin() {

    if ( this.roomRef || this.connecting ) return;

    this.openPanel();
    this.setCode( '' );
    if ( this.dom.ready ) this.dom.ready.hidden = true;
    if ( this.dom.opponent ) this.dom.opponent.hidden = true;
    this.hideResult();

    if ( ! this.db ) {
      this.setStatus( 'Firebase is not configured. Fill js/firebase-config.js first.', 'error' );
      return;
    }

    if ( this.dom.join ) this.dom.join.hidden = false;
    this.setStatus( 'Enter the 4-digit room code' );

    if ( this.dom.input ) {
      this.dom.input.value = '';
      this.dom.input.focus();
    }

  }

  openPanel() {

    if ( this.dom.panel ) this.dom.panel.hidden = false;

  }

  hidePanel() {

    if ( this.dom.panel ) this.dom.panel.hidden = true;

  }

  setStatus( text, tone ) {

    if ( ! this.dom.status ) return;

    this.dom.status.textContent = text || '';
    this.dom.status.dataset.tone = tone || '';

  }

  setCode( code ) {

    if ( ! this.dom.code ) return;

    this.dom.code.textContent = code || '';
    this.dom.code.hidden = ! code;

  }

  hideResult() {

    if ( this.dom.result ) this.dom.result.hidden = true;

  }

  showLobby( meReady ) {

    this.openPanel();
    this.setCode( this.roomCode );

    if ( this.dom.join ) this.dom.join.hidden = true;

    if ( this.dom.ready ) {
      this.dom.ready.hidden = false;
      this.dom.ready.textContent = meReady ? 'Cancel ready' : 'Ready';
      this.dom.ready.classList.toggle( 'is-ready', !! meReady );
    }

    if ( this.dom.opponent ) this.dom.opponent.hidden = true;
    this.hideResult();

  }

  showRace() {

    this.openPanel();
    this.setCode( this.roomCode );

    if ( this.dom.join ) this.dom.join.hidden = true;
    if ( this.dom.ready ) this.dom.ready.hidden = true;
    if ( this.dom.opponent ) this.dom.opponent.hidden = false;

    this.hideResult();
    this.opponentView.draw();

  }

  async createRoom() {

    if ( ! this.db || this.roomRef || this.connecting ) return;

    this.connecting = true;

    try {

      let code = '';

      for ( let i = 0; i < 5; i++ ) {

        const candidate = String( Math.floor( 1000 + Math.random() * 9000 ) );
        const snap = await this.db.ref( 'rooms/' + candidate ).once( 'value' );

        if ( ! snap.exists() ) {
          code = candidate;
          break;
        }

      }

      if ( ! code ) {
        this.setStatus( 'Could not create a room. Try again.', 'error' );
        return;
      }

      const ref = this.db.ref( 'rooms/' + code );

      this.roomCode = code;
      this.role = 'host';
      this.roomRef = ref;
      this.presenceRef = ref;
      this.room = null;

      this.phase = MP_PHASE.LOBBY;
      this.activeScramble = '';
      this.scrambleMarked = '';
      this.localTime = 0;

      this.game.setGameMode( 'multiplayer' );
      this.game.resetCube();

      this.showLobby( false );
      this.setStatus( 'Share the code with your opponent' );

      await ref.set( {
        status: 'lobby',
        scramble: '',
        startAt: 0,
        players: {
          host: { ready: false, scrambleDone: false, finishedAt: 0, rematch: false },
        },
      } );

      try {
        const pending = ref.onDisconnect().remove();
        if ( pending && pending.catch ) pending.catch( () => {} );
      } catch ( e ) {}

      this.listen();

    } catch ( error ) {

      this.setStatus( 'Connection error. Check your internet and try again.', 'error' );
      this.stopListening();
      if ( this.game.gameMode === 'multiplayer' ) this.game.setGameMode( 'solo' );
      this.roomRef = null;
      this.presenceRef = null;
      this.roomCode = '';
      this.role = '';
      this.room = null;
      this.phase = MP_PHASE.IDLE;

    } finally {

      this.connecting = false;

    }

  }

  async joinRoom( value ) {

    const code = String( value || '' ).trim();

    if ( ! /^\d{4}$/.test( code ) ) {
      this.setStatus( 'Enter a 4-digit room code', 'error' );
      return;
    }

    if ( ! this.db || this.roomRef || this.connecting ) return;

    this.connecting = true;

    try {

      const ref = this.db.ref( 'rooms/' + code );
      const snap = await ref.once( 'value' );
      const room = snap.val();

      if ( ! room || ! room.players || ! room.players.host ) {
        this.setStatus( 'Room not found', 'error' );
        return;
      }

      if ( room.status !== 'lobby' ) {
        this.setStatus( 'Game already in progress', 'error' );
        return;
      }

      if ( room.players.guest ) {
        this.setStatus( 'Room is full', 'error' );
        return;
      }

      this.roomCode = code;
      this.role = 'guest';
      this.roomRef = ref;
      this.presenceRef = ref.child( 'players/guest' );
      this.room = room;

      this.phase = MP_PHASE.LOBBY;
      this.activeScramble = '';
      this.scrambleMarked = '';
      this.localTime = 0;

      this.game.setGameMode( 'multiplayer' );
      this.game.resetCube();

      this.listen();

      try {
        const pending = this.presenceRef.onDisconnect().remove();
        if ( pending && pending.catch ) pending.catch( () => {} );
      } catch ( e ) {}

      await this.presenceRef.set( { ready: false, scrambleDone: false, finishedAt: 0, rematch: false } );

    } catch ( error ) {

      this.setStatus( 'Connection error. Check your internet and try again.', 'error' );
      this.stopListening();
      if ( this.game.gameMode === 'multiplayer' ) this.game.setGameMode( 'solo' );
      this.roomRef = null;
      this.presenceRef = null;
      this.roomCode = '';
      this.role = '';
      this.room = null;
      this.phase = MP_PHASE.IDLE;

    } finally {

      this.connecting = false;

    }

  }

  listen() {

    this.stopListening();

    this.listener = snapshot => this.handleRoom( snapshot.val() );
    this.roomRef.on( 'value', this.listener );

  }

  stopListening() {

    if ( this.roomRef && this.listener ) this.roomRef.off( 'value', this.listener );

    this.listener = null;

  }

  toggleReady() {

    if ( ! this.roomRef || ! this.room ) return;

    const me = this.room.players && this.room.players[ this.role ];
    const ready = ! ( me && me.ready );

    this.roomRef.child( 'players/' + this.role + '/ready' ).set( ready );

  }

  startScramble() {

    if ( this.role !== 'host' || ! this.roomRef ) return;

    const game = this.game;

    game.scrambler.dificulty = 0;
    game.scrambler.scramble();

    const scramble = game.scrambler.print;

    this.phase = MP_PHASE.SCRAMBLING;
    this.activeScramble = scramble;
    this.scrambleMarked = '';
    this.localTime = 0;

    this.roomRef.update( {
      status: 'scrambling',
      scramble: scramble,
      startAt: 0,
      'players/host/ready': false,
      'players/host/scrambleDone': false,
      'players/host/finishedAt': 0,
      'players/host/rematch': false,
      'players/host/moves': null,
      'players/guest/ready': false,
      'players/guest/scrambleDone': false,
      'players/guest/finishedAt': 0,
      'players/guest/rematch': false,
      'players/guest/moves': null,
    } );

    this.startLocalScramble( scramble );

  }

  startLocalScramble( scramble ) {

    const game = this.game;

    this.phase = MP_PHASE.SCRAMBLING;
    this.activeScramble = scramble;
    this.scrambleMarked = '';
    this.localTime = 0;

    game.controls.cancelQueue();
    game.resetCube();
    game.scrambler.scramble( scramble );

    const moves = game.scrambler.converted.slice();

    this.hideResult();
    this.showRace();

    if ( game.state !== STATE.Playing ) game.game( SHOW );

    game.controls.isScrambling = true;
    game.controls.disable();
    game.controls.playMoves( moves, 100, () => this.markScrambleDone() );

  }

  markScrambleDone() {

    if ( ! this.roomRef || ! this.activeScramble ) return;
    if ( this.scrambleMarked === this.activeScramble ) return;

    this.scrambleMarked = this.activeScramble;
    this.roomRef.child( 'players/' + this.role + '/scrambleDone' ).set( true );

  }

  beginRace( startAt ) {

    const game = this.game;

    this.phase = MP_PHASE.PLAYING;
    this.localTime = 0;

    this.hideResult();
    this.showRace();
    this.setStatus( 'Get ready…' );

    if ( game.controls.isScrambling ) game.controls.finishQueueNow();

    game.controls.isScrambling = false;
    game.controls.disable();

    if ( game.state !== STATE.Playing ) game.game( SHOW );

    game.timer.start( false, startAt );

    clearTimeout( this.startTimer );

    const delay = Math.max( 0, ( startAt || Date.now() ) - Date.now() );

    this.startTimer = setTimeout( () => {

      if ( this.phase !== MP_PHASE.PLAYING ) return;

      game.controls.enable();
      this.setStatus( 'Solve it!' );

    }, delay );

  }

  onLocalMove( move ) {

    if ( this.game.gameMode !== 'multiplayer' ) return;
    if ( this.phase !== MP_PHASE.PLAYING ) return;
    if ( ! this.roomRef || ! move ) return;

    this.roomRef.child( 'players/' + this.role + '/moves' ).push( { move: move, t: Date.now() } );

  }

  finish() {

    if ( this.game.gameMode !== 'multiplayer' ) return;
    if ( this.phase !== MP_PHASE.PLAYING ) return;

    this.phase = MP_PHASE.FINISHED;

    clearTimeout( this.startTimer );
    this.startTimer = null;

    const game = this.game;

    game.controls.disable();

    const result = game.timer.stop();
    this.localTime = result.millis;

    if ( this.roomRef ) this.roomRef.child( 'players/' + this.role + '/finishedAt' ).set( Date.now() );

    this.showResult();

  }

  rematch() {

    if ( ! this.roomRef || ! this.room ) return;

    if ( this.role === 'host' ) this.resetRoom();
    else this.roomRef.child( 'players/guest/rematch' ).set( true );

  }

  resetRoom() {

    if ( ! this.roomRef || this.role !== 'host' ) return;

    this.roomRef.update( {
      status: 'lobby',
      scramble: '',
      startAt: 0,
      'players/host/ready': false,
      'players/host/scrambleDone': false,
      'players/host/finishedAt': 0,
      'players/host/rematch': false,
      'players/host/moves': null,
      'players/guest/ready': false,
      'players/guest/scrambleDone': false,
      'players/guest/finishedAt': 0,
      'players/guest/rematch': false,
      'players/guest/moves': null,
    } );

  }

  updateOpponent( room ) {

    const otherRole = ( this.role === 'host' ) ? 'guest' : 'host';
    const other = room.players && room.players[ otherRole ];
    const moves = [];

    if ( other && other.moves ) {

      Object.keys( other.moves ).sort().forEach( key => {

        const entry = other.moves[ key ];
        if ( entry && entry.move ) moves.push( entry.move );

      } );

    }

    this.opponentView.rebuild( room.scramble || '', moves );

    if ( this.dom.opponentMoves ) {
      this.dom.opponentMoves.textContent = moves.length + ( moves.length === 1 ? ' move' : ' moves' );
    }

  }

  handleRoom( room ) {

    if ( ! this.roomRef ) return;

    if ( ! room || ! room.players || ! room.players.host ) {

      this.setStatus( 'Room closed', 'error' );
      this.cleanup();
      return;

    }

    this.room = room;

    const players = room.players;
    const otherRole = ( this.role === 'host' ) ? 'guest' : 'host';
    const other = players[ otherRole ];

    this.updateOpponent( room );

    if ( room.status === 'lobby' ) {

      if ( this.phase !== MP_PHASE.LOBBY ) this.enterLobby();

      const me = players[ this.role ];

      this.showLobby( me && me.ready );

      if ( ! other ) this.setStatus( this.role === 'host' ? 'Share the code with your opponent' : 'Waiting for the host…' );
      else if ( me && me.ready && other.ready ) this.setStatus( 'Starting…' );
      else if ( other.ready ) this.setStatus( 'Opponent is ready' );
      else if ( me && me.ready ) this.setStatus( 'Waiting for opponent to ready up' );
      else this.setStatus( 'Press Ready when you are set' );

      if ( this.role === 'host' && players.host && players.guest && players.host.ready && players.guest.ready ) {
        this.startScramble();
      }

      return;

    }

    if ( room.status === 'scrambling' ) {

      if ( ! other ) {

        if ( this.role === 'host' ) this.resetRoom();
        return;

      }

      if ( this.phase !== MP_PHASE.SCRAMBLING || this.activeScramble !== room.scramble ) {
        this.startLocalScramble( room.scramble );
      }

      if ( this.role === 'host' && players.host && players.host.scrambleDone && other.scrambleDone ) {
        this.roomRef.update( { status: 'playing', startAt: Date.now() + 1200 } );
      }

      return;

    }

    if ( room.status === 'playing' || room.status === 'finished' ) {

      if ( ! other ) {

        if ( this.role === 'host' ) {
          this.setStatus( 'Opponent left', 'error' );
          this.resetRoom();
        }
        return;

      }

      if ( room.status === 'playing' && this.phase !== MP_PHASE.PLAYING && this.phase !== MP_PHASE.FINISHED ) {
        this.beginRace( room.startAt || 0 );
      }

      if ( room.status === 'playing' && this.role === 'host' && players.host && players.guest && players.host.finishedAt && players.guest.finishedAt ) {
        this.roomRef.update( { status: 'finished' } );
      }

      if ( this.phase === MP_PHASE.FINISHED || room.status === 'finished' ) this.showResult();

      if ( room.status === 'finished' && this.role === 'host' && ( ( players.host && players.host.rematch ) || ( players.guest && players.guest.rematch ) ) ) {
        this.resetRoom();
      }

    }

  }

  showResult() {

    const room = this.room;

    if ( ! room || ! this.dom.result ) return;

    const players = room.players || {};
    const me = players[ this.role ];
    const otherRole = ( this.role === 'host' ) ? 'guest' : 'host';
    const other = players[ otherRole ];

    const mine = ( me && me.finishedAt && room.startAt ) ? ( me.finishedAt - room.startAt ) : this.localTime;
    const theirs = ( other && other.finishedAt && room.startAt ) ? ( other.finishedAt - room.startAt ) : null;

    if ( theirs === null ) this.dom.outcome.textContent = 'Solved! Waiting for the opponent…';
    else if ( mine < theirs ) this.dom.outcome.textContent = 'You win!';
    else if ( mine > theirs ) this.dom.outcome.textContent = 'You lose';
    else this.dom.outcome.textContent = 'Draw';

    if ( this.dom.me ) this.dom.me.textContent = mpFormatTime( mine );
    if ( this.dom.op ) this.dom.op.textContent = ( theirs === null ) ? '—' : mpFormatTime( theirs );

    this.dom.result.hidden = false;

    const both = room.status === 'finished';

    if ( this.dom.rematch ) {

      this.dom.rematch.hidden = ! both;

      const waiting = both && this.role === 'guest' && players.guest && players.guest.rematch;

      this.dom.rematch.textContent = waiting ? 'Waiting for the host…' : 'Rematch';
      this.dom.rematch.disabled = !! waiting;

    }

    this.setStatus( 'Finished' );

  }

  enterLobby() {

    clearTimeout( this.startTimer );
    this.startTimer = null;

    this.phase = MP_PHASE.LOBBY;
    this.localTime = 0;
    this.activeScramble = '';
    this.scrambleMarked = '';

    const game = this.game;
    const wasPlaying = game.state === STATE.Playing;

    game.controls.cancelQueue();

    if ( wasPlaying ) game.game( HIDE );

    game.resetCube();

    this.hideResult();
    this.opponentView.reset();
    this.opponentView.draw();

  }

  cleanup() {

    clearTimeout( this.startTimer );
    this.startTimer = null;

    this.stopListening();

    if ( this.presenceRef ) {

      try {
        const pending = this.presenceRef.onDisconnect().cancel();
        if ( pending && pending.catch ) pending.catch( () => {} );
      } catch ( e ) {}

      this.presenceRef = null;

    }

    const game = this.game;
    const wasPlaying = game.state === STATE.Playing;

    game.controls.cancelQueue();

    if ( wasPlaying ) game.game( HIDE );

    game.setGameMode( 'solo' );
    game.resetCube();

    this.roomRef = null;
    this.roomCode = '';
    this.role = '';
    this.room = null;
    this.phase = MP_PHASE.IDLE;
    this.localTime = 0;
    this.activeScramble = '';
    this.scrambleMarked = '';

    this.hidePanel();
    this.opponentView.reset();
    this.opponentView.draw();

  }

  leave() {

    const ref = this.roomRef;

    if ( ! ref ) {
      this.hidePanel();
      return;
    }

    const role = this.role;

    this.stopListening();

    if ( role === 'host' ) ref.remove();
    else ref.child( 'players/guest' ).remove();

    this.cleanup();

  }

}
