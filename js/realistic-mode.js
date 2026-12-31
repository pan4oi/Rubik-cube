// Realistic Mode: drive the cube with hands instead of the mouse.
//
// Grab (pinch) is the gesture model:
//   point an open hand at the cube                     -> the reticle marks a sticker
//   pinch (thumb + index) or a closed fist over it     -> grab that layer
//   move the grabbing hand                             -> spin the layer
//   open the hand                                      -> snap to 90 degrees
//   open palm drag (one or two hands)                  -> orbit the whole cube
//
// Mapping
//   MediaPipe landmarks are image-normalized (0..1). They are mirrored (the
//   webcam preview is a mirror) and mapped to CSS pixels over the game canvas,
//   then raycast into the cube. The grabbed sticker gives a face normal and a
//   point. Screen-space hand movement is converted to a tangent on that face,
//   and the rotation axis is `r x t` quantized to the nearest cube axis - the
//   axis whose rotation actually moves the grabbed point along the drag.
//
// Every rotation goes through Controls.startHandLayer/rotateHandLayer/
// endHandLayer, so the timer, localStorage and the solved check behave exactly
// as for a mouse move.

const HAND = {
  WRIST: 0,
  THUMB_IP: 3,
  THUMB_TIP: 4,
  INDEX_MCP: 5,
  INDEX_PIP: 6,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  MIDDLE_PIP: 10,
  MIDDLE_TIP: 12,
  RING_PIP: 14,
  RING_TIP: 16,
  PINKY_PIP: 18,
  PINKY_TIP: 20,
};

const HAND_TIPS = [ HAND.THUMB_TIP, HAND.INDEX_TIP, HAND.MIDDLE_TIP, HAND.RING_TIP, HAND.PINKY_TIP ];
const HAND_PIPS = [ HAND.THUMB_IP, HAND.INDEX_PIP, HAND.MIDDLE_PIP, HAND.RING_PIP, HAND.PINKY_PIP ];

const HAND_CONNECTIONS = [
  [ 0, 1 ], [ 1, 2 ], [ 2, 3 ], [ 3, 4 ],
  [ 0, 5 ], [ 5, 6 ], [ 6, 7 ], [ 7, 8 ],
  [ 5, 9 ], [ 9, 10 ], [ 10, 11 ], [ 11, 12 ],
  [ 9, 13 ], [ 13, 14 ], [ 14, 15 ], [ 15, 16 ],
  [ 13, 17 ], [ 17, 18 ], [ 18, 19 ], [ 19, 20 ],
  [ 0, 17 ],
];

const PINCH_START = 0.45;
const PINCH_END = 0.62;
const GRAB_DEADZONE = 14;
const ORBIT_DEADZONE = 18;

// Hand tracking drops a frame or two now and then. Hold the gesture together
// for this long before giving up, so a blink does not end a turn.
const LOST_GRACE = 180;

const SENSITIVITY_KEY = 'theCube_handsSensitivity';
const SENSITIVITY_DEFAULT = 1.15;
const SENSITIVITY_MIN = 0.6;
const SENSITIVITY_MAX = 2;

const FINGER_TIPS = [ HAND.INDEX_TIP, HAND.MIDDLE_TIP, HAND.RING_TIP, HAND.PINKY_TIP ];
const FINGER_PIPS = [ HAND.INDEX_PIP, HAND.MIDDLE_PIP, HAND.RING_PIP, HAND.PINKY_PIP ];

class RealisticMode {

  constructor( game ) {

    this.game = game;

    this.active = false;
    this.playing = false;
    this.hands = [];

    this.grab = null;
    this.orbit = null;
    this.pendingOrbit = null;

    this.sensitivity = this.loadSensitivity();

    this.pinched = {};
    this.mouseSuppressed = false;
    this.startId = 0;
    this.starting = false;

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.planePoint = new THREE.Vector3();
    this.cameraDirection = new THREE.Vector3();
    this.tmpQuaternion = new THREE.Quaternion();
    this.tmpScale = new THREE.Vector3();

    this.dom = {
      panel: document.querySelector( '.hands' ),
      toggle: document.querySelector( '.hands__toggle' ),
      video: document.querySelector( '.hands__video' ),
      overlay: document.querySelector( '.hands__overlay' ),
      hologram: document.querySelector( '.hands__hologram' ),
      cursor: document.querySelector( '.hands__cursor' ),
      cursorLabel: document.querySelector( '.hands__cursor-label' ),
      status: document.querySelector( '.hands__status' ),
      sensitivity: document.querySelector( '.hands__sensitivity' ),
      sensitivityValue: document.querySelector( '.hands__sensitivity-value' ),
    };

    this.preview = this.dom.overlay ? this.dom.overlay.getContext( '2d' ) : null;

    // The hologram floats in the player's hand in the camera preview. It only
    // draws: this class still owns every gesture and every turn.
    this.hologram = new HandHologram( this.game, { canvas: this.dom.hologram } );
    this.metrics = [];

    // A ring drawn on the main cube under the hand. The camera panel is small
    // and off to the side; without this the player has to guess where a pinch
    // in the camera frame lands on the cube they are looking at.
    this.target = new THREE.Mesh(
      new THREE.RingBufferGeometry( 0.072, 0.098, 44 ),
      new THREE.MeshBasicMaterial( {
        color: 0x9be8ff,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      } )
    );

    this.target.renderOrder = 999;
    this.target.visible = false;
    this.game.world.scene.add( this.target );

    this.tracker = new HandTracker( {
      video: this.dom.video,
      basePath: './vendor/mediapipe',
    } );

    this.tracker.onHands = hands => this.onHands( hands );
    this.tracker.onStatus = ( status, error ) => this.onTrackerStatus( status, error );

    this.bindUi();
    this.setPlaying( false );

  }

  bindUi() {

    this.onToggleClick = event => {

      event.stopPropagation();
      this.toggle();

    };

    this.onSensitivityInput = () => {

      this.setSensitivity( parseFloat( this.dom.sensitivity.value ) );

    };

    this.onKeyDown = event => {

      if ( event.repeat ) return;
      if ( this.game.gameMode === 'multiplayer' ) return;

      if ( event.key === 'h' || event.key === 'H' ) {

        if ( this.game.state === STATE.Playing ) this.toggle();

      } else if ( event.key === 'Escape' && this.active ) {

        this.deactivate();

      }

    };

    if ( this.dom.toggle ) this.dom.toggle.addEventListener( 'click', this.onToggleClick, false );

    if ( this.dom.sensitivity ) {

      this.dom.sensitivity.value = this.sensitivity;
      this.updateSensitivityLabel();
      this.dom.sensitivity.addEventListener( 'input', this.onSensitivityInput, false );

    }

    window.addEventListener( 'keydown', this.onKeyDown, false );
    this.enabled = true;

  }

  enable() {

    if ( this.enabled ) return;
    this.enabled = true;

    if ( this.dom.toggle ) this.dom.toggle.addEventListener( 'click', this.onToggleClick, false );
    if ( this.dom.sensitivity ) this.dom.sensitivity.addEventListener( 'input', this.onSensitivityInput, false );

    window.addEventListener( 'keydown', this.onKeyDown, false );

  }

  disable() {

    if ( ! this.enabled ) return;
    this.enabled = false;

    if ( this.dom.toggle ) this.dom.toggle.removeEventListener( 'click', this.onToggleClick, false );
    if ( this.dom.sensitivity ) this.dom.sensitivity.removeEventListener( 'input', this.onSensitivityInput, false );

    window.removeEventListener( 'keydown', this.onKeyDown, false );

  }

  // The toggle only makes sense during a game. Game calls this from its state
  // machine so leaving the game turns the camera light off.
  setPlaying( playing ) {

    playing = playing && this.game.gameMode !== 'multiplayer';

    this.playing = playing;

    if ( this.dom.toggle ) this.dom.toggle.hidden = ! playing;

    if ( playing ) {

      this.enable();
      return;

    }

    this.deactivate();
    this.disable();

  }

  async toggle() {

    if ( this.active ) this.deactivate();
    else await this.activate();

  }

  async activate() {

    if ( this.active || this.starting ) return;
    if ( this.game.gameMode === 'multiplayer' ) return;

    if ( this.game.state !== STATE.Playing ) {

      this.flash( 'Start a game first' );
      return;

    }

    this.starting = true;
    this.active = true;

    const startId = ++ this.startId;

    this.dom.panel.hidden = false;
    this.dom.panel.classList.remove( 'is-error' );
    document.body.classList.add( 'hands-on' );

    if ( this.dom.toggle ) this.dom.toggle.classList.remove( 'is-error' );

    this.showStatus( 'Waiting for camera permission…' );

    try {

      await this.tracker.start();

      // The user may have switched the mode off, or left the game, while the
      // model was loading. Stop the camera that just came up.
      if ( startId !== this.startId || ! this.active ) {

        this.tracker.stop();
        return;

      }

    } catch ( error ) {

      if ( startId === this.startId ) {

        this.active = false;

        this.showStatus( error.message, 'error' );
        this.dom.panel.classList.add( 'is-error' );

        if ( this.dom.toggle ) this.dom.toggle.classList.add( 'is-error' );

      }

    } finally {

      if ( startId === this.startId ) this.starting = false;

    }

  }

  deactivate() {

    this.startId++;
    this.starting = false;

    if ( this.grab ) this.releaseGrab( true );
    if ( this.orbit ) this.endOrbit();

    this.active = false;
    this.hands = [];
    this.pendingOrbit = null;

    this.pinched = {};

    this.hideCursor();

    if ( this.tracker ) this.tracker.stop();
    if ( this.hologram ) this.hologram.clear();

    if ( this.dom.panel ) {

      this.dom.panel.hidden = true;
      this.dom.panel.classList.remove( 'is-error' );

    }

    if ( this.dom.toggle ) this.dom.toggle.classList.remove( 'is-error' );

    document.body.classList.remove( 'hands-on' );

  }

  onTrackerStatus( status, error ) {

    if ( status === 'camera' ) {

      this.showStatus( 'Waiting for camera permission…' );

    } else if ( status === 'model' ) {

      this.showStatus( 'Loading hand model…' );

    } else if ( status === 'running' ) {

      this.showStatus( 'Pinch a sticker and drag to turn that layer. The ring shows where your hand is pointing.' );

    } else if ( status === 'error' ) {

      // Never leave a grabbed layer (or the mouse) stuck if tracking dies
      // mid-gesture.
      if ( this.grab ) this.releaseGrab( true );
      if ( this.orbit ) this.endOrbit();

      this.pendingOrbit = null;
      this.active = false;
      this.metrics = [];
      if ( this.hologram ) this.hologram.clear();
      this.hideCursor();
      this.dom.panel.classList.add( 'is-error' );
      this.showStatus( error ? error.message : 'Hand tracking stopped.', 'error' );

    }

  }

  onHands( hands ) {

    if ( ! this.active ) return;

    // Never let a malformed detection (fewer than 21 landmarks) reach the
    // gesture math or the skeleton overlay.
    hands = hands.filter( hand => hand.landmarks && hand.landmarks.length >= 21 );

    this.hands = hands;

    this.drawPreview( hands );
    this.processHands( hands );
    this.updateCursor( this.metrics );
    this.drawHologram();

  }

  // ---------------------------------------------------------------------
  // Gesture state machine
  // ---------------------------------------------------------------------

  processHands( hands ) {

    const metrics = hands.map( hand => this.measureHand( hand ) );

    this.metrics = metrics;

    this.processPinch( metrics );

  }

  processPinch( metrics ) {

    if ( this.grab ) {

      this.updateGrab( metrics );

    } else if ( this.orbit ) {

      this.updateOrbit( metrics );

    } else {

      this.updateIdle( metrics );

    }

  }

  measureHand( hand ) {

    const lm = hand.landmarks;
    const span = Math.max( this.distance( lm[ HAND.WRIST ], lm[ HAND.MIDDLE_MCP ] ), 0.0001 );
    const pinch = this.distance( lm[ HAND.THUMB_TIP ], lm[ HAND.INDEX_TIP ] ) / span;

    // Extension of the four fingers only. The thumb is unreliable in a
    // front-facing webcam, and an open palm should not require it.
    let fingers = 0;

    for ( let i = 1; i < HAND_TIPS.length; i++ ) {

      const tip = this.distance( lm[ HAND_TIPS[ i ] ], lm[ HAND.WRIST ] );
      const pip = this.distance( lm[ HAND_PIPS[ i ] ], lm[ HAND.WRIST ] );

      if ( tip > pip * 1.08 ) fingers++;

    }

    let pinched = this.pinched[ hand.id ] === true;

    if ( pinched && pinch > PINCH_END ) pinched = false;
    if ( ! pinched && pinch < PINCH_START ) pinched = true;

    this.pinched[ hand.id ] = pinched;

    // The index fingertip aims the reticle while the hand is open.
    const fingertips = [];

    for ( let i = 0; i < FINGER_TIPS.length; i++ ) {

      const tip = lm[ FINGER_TIPS[ i ] ];
      const pip = lm[ FINGER_PIPS[ i ] ];
      const toTip = this.distance( tip, lm[ HAND.WRIST ] );
      const toPip = this.distance( pip, lm[ HAND.WRIST ] );

      fingertips.push( {
        index: i,
        tip,
        extended: toTip > toPip * 1.08,
        strength: ( toTip - toPip ) / span,
      } );

    }

    // A closed fist grabs too, using the knuckles as the grab point.
    const fist = fingers === 0 && ! pinched;
    const grabPoint = fist
      ? lm[ HAND.MIDDLE_MCP ]
      : this.lerp( lm[ HAND.THUMB_TIP ], lm[ HAND.INDEX_TIP ], 0.5 );

    return {
      hand,
      id: hand.id,
      pinch,
      extended: fingers,
      pinched,
      fist,
      grab: pinched || fist,
      open: fingers === 4 && ! pinched,
      grabPoint,
      fingertips,
      span,
      palm: this.lerp( lm[ HAND.WRIST ], lm[ HAND.MIDDLE_MCP ], 0.5 ),
    };

  }


  updateIdle( metrics ) {

    const controls = this.game.controls;

    const usable = this.playing
      && controls.enabled === true
      && controls.scramble === null
      && controls.state === STILL;

    if ( ! usable ) {

      this.pendingOrbit = null;
        return;

    }

    // 1. Grab: a pinching or fisted hand resting on a sticker.

    for ( const metric of metrics ) {

      const screen = this.toScreen( metric.grabPoint );
      const hit = this.pickCube( screen );

      if ( ! hit ) continue;

      if ( metric.grab ) {

        this.beginGrab( metric, hit );
        return;

      }

    }

    // 2. Orbit: one or two open palms. Wait for a deliberate drag before
    // starting so a hand hovering in frame does not spin the cube.

    const open = metrics.filter( metric => metric.open );

    if ( open.length === 0 ) {

      this.pendingOrbit = null;
      return;

    }

    this.beginOrbitFrom( open );

  }

  // Wait for a deliberate drag before the whole cube starts orbiting.
  beginOrbitFrom( open ) {

    const midpoint = this.midpoint( open.map( metric => this.toScreen( metric.palm ) ) );

    if ( ! this.pendingOrbit || this.pendingOrbit.count !== open.length ) {

      this.pendingOrbit = { start: midpoint, last: midpoint, count: open.length };
      return false;

    }

    if ( midpoint.distanceTo( this.pendingOrbit.start ) < ORBIT_DEADZONE ) return false;

    if ( ! this.game.controls.startHandOrbit() ) return false;

    this.suppressMouse();

    this.orbit = { last: midpoint, count: open.length, lostSince: 0 };
    this.pendingOrbit = null;

    return true;

  }

  beginGrab( metric, hit ) {

    this.pendingOrbit = null;

    const cube = this.game.cube;
    const world = hit.point.clone();
    const local = cube.object.worldToLocal( world.clone() );

    // Prefer the actual face that was hit over the dominant local coordinate:
    // on a corner both disagree, and the face is what the user grabbed.
    const normal = hit.face
      ? this.dominantAxis( this.toCubeDirection(
          hit.face.normal
            .clone()
            .applyMatrix3( new THREE.Matrix3().getNormalMatrix( hit.object.matrixWorld ) )
            .normalize()
        ) ).vector
      : this.dominantAxis( local ).vector;

    this.game.world.camera.getWorldDirection( this.cameraDirection );

    this.grab = {
      id: metric.id,
      piece: hit.object.parent,
      local,
      normal,
      plane: new THREE.Plane().setFromNormalAndCoplanarPoint( this.cameraDirection, world ),
      lastWorld: world,
      startScreen: this.toScreen( metric.grabPoint ),
      screen: this.toScreen( metric.grabPoint ),
      started: false,
      axis: null,
      direction: null,
      radius: 1,
      layer: null,
      angle: 0,
      lostSince: 0,
    };

    this.suppressMouse();

  }

  updateGrab( metrics ) {

    const grab = this.grab;

    const metric = metrics.find( item => item.id === grab.id );

    // Tracking lost: hold the layer still for a moment (MediaPipe drops the
    // odd frame), then snap whatever has been rotated so far.
    if ( ! metric ) {

      const now = performance.now();

      if ( ! grab.lostSince ) grab.lostSince = now;
      if ( now - grab.lostSince < LOST_GRACE ) return;

      this.releaseGrab( false );
      return;

    }

    grab.lostSince = 0;

    if ( ! metric.grab ) {

      this.releaseGrab( false );
      return;

    }

    const screen = this.toScreen( metric.grabPoint );
    grab.screen.copy( screen );

    if ( ! grab.started ) {

      if ( screen.distanceTo( grab.startScreen ) < GRAB_DEADZONE ) return;

      if ( ! this.startGrabRotation( screen ) ) {

        this.releaseGrab( true );
        return;

      }

      const anchor = this.projectToGrabPlane( screen );
      if ( anchor ) grab.lastWorld.copy( anchor );

      return;

    }

    const world = this.projectToGrabPlane( screen );
    if ( ! world ) return;

    const worldDelta = world.clone().sub( grab.lastWorld );
    grab.lastWorld.copy( world );

    const localDelta = this.toCubeDirection( worldDelta );
    const along = localDelta.dot( grab.direction );

    // Clamp per-frame rotation: a tracking jump should not spin the layer
    // by half a turn in one frame.
    const angle = THREE.Math.clamp( along / grab.radius, -0.35, 0.35 ) * this.sensitivity;

    if ( Math.abs( angle ) < 0.0005 ) return;

    if ( this.game.controls.rotateHandLayer( angle ) ) {

      grab.angle += angle;

    }

  }

  startGrabRotation( screen ) {

    const grab = this.grab;
    const camera = this.game.world.camera;

    // Screen-aligned directions expressed in cube-local space.
    const worldRight = new THREE.Vector3().setFromMatrixColumn( camera.matrixWorld, 0 ).normalize();
    const worldUp = new THREE.Vector3().setFromMatrixColumn( camera.matrixWorld, 1 ).normalize();

    const right = this.toCubeDirection( worldRight );
    const up = this.toCubeDirection( worldUp );

    const horizontal = Math.abs( grab.screen.x - grab.startScreen.x ) >= Math.abs( grab.screen.y - grab.startScreen.y );
    const tangent = ( horizontal ) ? right : up;

    // The drag has to happen on the face that was grabbed.
    tangent.addScaledVector( grab.normal, - tangent.dot( grab.normal ) );

    if ( tangent.lengthSq() < 1e-4 ) return false;
    tangent.normalize();

    // The axis whose rotation moves the grabbed point along the tangent:
    // v = A x r, so A = r x t (for r perpendicular to t).
    const axis = grab.local.clone().cross( tangent );

    if ( axis.lengthSq() < 1e-6 ) return false;

    const dominant = this.dominantAxis( axis );
    const layer = this.game.controls.getLayerAtPiece( grab.piece, dominant.axis );

    if ( ! layer || layer.length === 0 ) return false;
    if ( ! this.game.controls.startHandLayer( dominant.vector, layer ) ) return false;

    grab.axis = dominant.vector;
    grab.direction = new THREE.Vector3().crossVectors( dominant.vector, grab.local ).normalize();
    grab.radius = Math.max( grab.local.length(), 0.25 );
    grab.layer = layer;
    grab.index = THREE.Math.clamp( Math.round( grab.piece.position[ dominant.axis ] * 3 ), - 1, 1 );
    grab.started = true;

    return true;

  }

  releaseGrab( cancel ) {

    const grab = this.grab;

    this.grab = null;
    this.restoreMouse();

    if ( ! grab ) return;

    if ( grab.started ) {

      if ( cancel ) this.game.controls.cancelHandLayer();
      else this.game.controls.endHandLayer();

    }


  }

  updateOrbit( metrics ) {

    const open = metrics.filter( metric => metric.open );

    if ( open.length === 0 ) {

      const now = performance.now();

      if ( ! this.orbit.lostSince ) this.orbit.lostSince = now;
      if ( now - this.orbit.lostSince < LOST_GRACE ) return;

      this.endOrbit();
      return;

    }

    this.orbit.lostSince = 0;

    const midpoint = this.midpoint( open.map( metric => this.toScreen( metric.palm ) ) );

    // Losing or gaining a hand moves the midpoint instantly. Jump the anchor
    // instead of spinning the cube by half a screen.
    if ( this.orbit.count !== open.length ) {

      this.orbit.count = open.length;
      this.orbit.last.copy( midpoint );
      return;

    }

    const dx = midpoint.x - this.orbit.last.x;
    const dy = midpoint.y - this.orbit.last.y;
    const width = this.game.world.width;
    const height = this.game.world.height;

    this.orbit.last.copy( midpoint );

    if ( Math.abs( dx ) + Math.abs( dy ) < 0.5 ) return;

    // Orbit around world axes, not camera axes: the cube then always ends up
    // on one of its 24 axis-aligned orientations after the snap, which keeps
    // the solved check (and the mouse controls) meaningful.
    const worldUp = new THREE.Vector3( 0, 1, 0 );
    const worldRight = new THREE.Vector3( 1, 0, 0 );

    if ( Math.abs( dx ) > 0 ) {

      this.game.controls.rotateHandOrbit( worldUp, dx / width * Math.PI );

    }

    if ( Math.abs( dy ) > 0 ) {

      this.game.controls.rotateHandOrbit( worldRight, dy / height * Math.PI );

    }

  }

  endOrbit() {

    this.orbit = null;
    this.restoreMouse();

    this.game.controls.endHandOrbit();

  }

  // ---------------------------------------------------------------------
  // Landmark -> screen / cube mapping
  // ---------------------------------------------------------------------

  toScreen( landmark ) {

    // Mirror x: the preview is a mirror, and moving the hand right should
    // move the pointer right on screen.
    return new THREE.Vector2(
      ( 1 - landmark.x ) * this.game.world.width,
      landmark.y * this.game.world.height
    );

  }

  toNDC( screen ) {

    return this.pointer.set(
      ( screen.x / this.game.world.width ) * 2 - 1,
      - ( screen.y / this.game.world.height ) * 2 + 1
    );

  }

  pickCube( screen ) {

    this.raycaster.setFromCamera( this.toNDC( screen ), this.game.world.camera );

    const hits = this.raycaster.intersectObjects( this.game.cube.cubes, true );

    return hits.length > 0 ? hits[ 0 ] : null;

  }

  projectToGrabPlane( screen ) {

    this.raycaster.setFromCamera( this.toNDC( screen ), this.game.world.camera );

    const point = this.planePoint;

    if ( ! this.raycaster.ray.intersectPlane( this.grab.plane, point ) ) return null;

    return point.clone();

  }

  toCubeDirection( worldVector ) {

    const cube = this.game.cube;

    cube.object.getWorldQuaternion( this.tmpQuaternion ).inverse();
    cube.object.getWorldScale( this.tmpScale );

    return worldVector
      .clone()
      .applyQuaternion( this.tmpQuaternion )
      .divideScalar( this.tmpScale.x || 1 );

  }

  dominantAxis( vector ) {

    const axes = [
      { axis: 'x', value: vector.x },
      { axis: 'y', value: vector.y },
      { axis: 'z', value: vector.z },
    ];

    const dominant = axes.reduce( ( a, b ) => Math.abs( a.value ) >= Math.abs( b.value ) ? a : b );
    const out = new THREE.Vector3();

    out[ dominant.axis ] = Math.sign( dominant.value ) || 1;

    return { axis: dominant.axis, vector: out };

  }

  midpoint( points ) {

    const out = new THREE.Vector2();

    points.forEach( point => out.add( point ) );

    return points.length > 0 ? out.divideScalar( points.length ) : out;

  }

  distance( a, b ) {

    const dx = a.x - b.x;
    const dy = a.y - b.y;

    return Math.sqrt( dx * dx + dy * dy );

  }

  lerp( a, b, t ) {

    return {
      x: a.x + ( b.x - a.x ) * t,
      y: a.y + ( b.y - a.y ) * t,
      z: ( a.z || 0 ) + ( ( b.z || 0 ) - ( a.z || 0 ) ) * t,
    };

  }

  // ---------------------------------------------------------------------
  // Mouse hand-off and UI
  // ---------------------------------------------------------------------

  suppressMouse() {

    if ( this.mouseSuppressed ) return;

    this.mouseSuppressed = true;
    this.game.controls.draggable.disable();

  }

  restoreMouse() {

    if ( ! this.mouseSuppressed ) return;

    this.mouseSuppressed = false;

    if ( this.game.controls.enabled ) this.game.controls.draggable.enable();

  }

  loadSensitivity() {

    try {

      const stored = parseFloat( localStorage.getItem( SENSITIVITY_KEY ) );

      if ( isFinite( stored ) ) return THREE.Math.clamp( stored, SENSITIVITY_MIN, SENSITIVITY_MAX );

    } catch ( error ) {}

    return SENSITIVITY_DEFAULT;

  }

  setSensitivity( value ) {

    if ( ! isFinite( value ) ) return;

    this.sensitivity = THREE.Math.clamp( value, SENSITIVITY_MIN, SENSITIVITY_MAX );

    if ( this.dom.sensitivity ) this.dom.sensitivity.value = this.sensitivity;

    this.updateSensitivityLabel();

    try {

      localStorage.setItem( SENSITIVITY_KEY, this.sensitivity );

    } catch ( error ) {}

  }

  updateSensitivityLabel() {

    if ( this.dom.sensitivityValue ) {

      this.dom.sensitivityValue.textContent = this.sensitivity.toFixed( 2 ) + '×';

    }

  }

  // ---------------------------------------------------------------------
  // Hologram feed
  // ---------------------------------------------------------------------
  //
  // The hologram only needs to know which hand to float over and which layer
  // is (or is about to be) turning. Everything is derived from the same state
  // the gestures already use, so the picture cannot disagree with the cube.

  drawHologram() {

    if ( ! this.hologram ) return;

    this.hologram.render( this.hologramInfo() );

  }

  hologramInfo() {

    const info = { handId: null, target: null, touch: null, label: '', hint: '' };

    if ( this.grab ) {

      info.handId = this.grab.id;
      info.hint = 'GRAB';

      if ( this.grab.started ) {

        const axis = this.axisName( this.grab.axis );

        if ( axis ) {

          info.target = {
            axis,
            index: this.grab.index,
            direction: Math.sign( this.grab.angle ) || 1,
          };

          info.label = this.layerLabel( axis, this.grab.index );

        }

      } else {

        info.touch = {
          local: this.grab.local,
          normal: this.grab.normal,
          face: this.hologram.faceKeyForNormal( this.grab.normal ),
        };

      }

    }

    return info;

  }

  axisName( vector ) {

    if ( ! vector ) return null;

    let best = 'x';

    [ 'y', 'z' ].forEach( axis => {

      if ( Math.abs( vector[ axis ] ) > Math.abs( vector[ best ] ) ) best = axis;

    } );

    return best;

  }

  // Plain language rather than cube notation: the label under the hologram
  // has to be readable at a glance in a 300px panel.
  layerLabel( axis, index ) {

    if ( axis === 'y' ) {

      return index > 0 ? 'Top row' : index < 0 ? 'Bottom row' : 'Middle row';

    }

    if ( axis === 'x' ) {

      return index > 0 ? 'Right column' : index < 0 ? 'Left column' : 'Middle column';

    }

    return index > 0 ? 'Front layer' : index < 0 ? 'Back layer' : 'Middle layer';

  }

  // ---------------------------------------------------------------------
  // On-cube pointer
  // ---------------------------------------------------------------------

  // Where a hand points, in image coordinates. An open hand aims with the
  // index fingertip; a pinch or fist uses the pinch point.
  pointerFor( metric ) {

    if ( ! metric ) return null;

    // Aim with the index fingertip. Only once the pinch closes does the
    // pointer move to the pinch point, which is where the grab actually
    // happens; using the midpoint while the hand is open makes the reticle
    // sit between two fingers and jump sideways as they come together.
    if ( ! metric.grab && metric.fingertips[ 0 ] ) return metric.fingertips[ 0 ].tip;

    return metric.grabPoint;

  }

  // The DOM reticle follows the hand over the whole window, so aiming does not
  // depend on the small camera preview. The 3D ring sits on the sticker the
  // raycast actually hit, which makes the hand-to-cube mapping visible.
  updateCursor( metrics ) {

    if ( ! this.active || ! this.dom.cursor || ! metrics || metrics.length === 0 ) {

      this.hideCursor();
      return;

    }

    let metric = this.grab ? metrics.find( item => item.id === this.grab.id ) : null;

    if ( ! metric ) {

      metric = metrics.find( item => {

        const point = this.pointerFor( item );
        return point && this.pickCube( this.toScreen( point ) );

      } ) || metrics[ 0 ];

    }

    const point = this.pointerFor( metric );

    if ( ! point ) {

      this.hideCursor();
      return;

    }

    const screen = this.toScreen( point );
    const width = this.game.world.width;
    const height = this.game.world.height;

    if ( screen.x < - 40 || screen.x > width + 40 || screen.y < - 40 || screen.y > height + 40 ) {

      this.hideCursor();
      return;

    }

    const hit = this.grab || this.orbit ? null : this.pickCube( screen );
    const pinched = metric.grab === true;

    this.dom.cursor.hidden = false;
    this.dom.cursor.classList.toggle( 'is-over', !! hit );
    this.dom.cursor.classList.toggle( 'is-grab', !! this.grab );
    this.dom.cursor.classList.toggle( 'is-orbit', !! this.orbit );
    this.dom.cursor.style.transform = 'translate3d(' + screen.x + 'px,' + screen.y + 'px,0)';

    let label = '';

    if ( this.grab ) {

      if ( this.grab.started ) {

        const axis = this.axisName( this.grab.axis );
        label = axis ? this.layerLabel( axis, this.grab.index ) : 'Turning';

      } else {

        label = 'Drag to turn';

      }

    } else if ( this.orbit ) {

      label = 'Orbit';

    } else if ( hit ) {

      label = pinched ? 'Drag to turn' : 'Pinch on this sticker';

    } else {

      label = 'Move over the cube';

    }

    if ( this.dom.cursorLabel ) this.dom.cursorLabel.textContent = label;

    if ( hit ) {

      this.showTarget( hit, pinched );

    } else {

      this.target.visible = false;

    }

  }

  showTarget( hit, active ) {

    if ( ! hit || ! hit.point ) return;

    const normal = hit.face
      ? hit.face.normal.clone()
          .applyMatrix3( new THREE.Matrix3().getNormalMatrix( hit.object.matrixWorld ) )
          .normalize()
      : this.game.world.camera.getWorldDirection( new THREE.Vector3() ).negate();

    this.target.position.copy( hit.point ).addScaledVector( normal, 0.006 );
    this.target.quaternion.setFromUnitVectors( new THREE.Vector3( 0, 0, 1 ), normal );

    const scale = this.game.cube.object.getWorldScale( new THREE.Vector3() ).x || 1;

    this.target.scale.setScalar( scale );
    this.target.material.color.setHex( active ? 0xff8e42 : 0x9be8ff );
    this.target.material.opacity = active ? 1 : 0.95;
    this.target.visible = true;

  }

  hideCursor() {

    if ( this.dom.cursor ) {

      this.dom.cursor.hidden = true;
      this.dom.cursor.classList.remove( 'is-over', 'is-grab', 'is-orbit' );

    }

    if ( this.target ) this.target.visible = false;

  }

  drawPreview( hands ) {

    if ( ! this.preview || ! this.dom.overlay ) return;

    const canvas = this.dom.overlay;
    const ctx = this.preview;
    const width = canvas.width;
    const height = canvas.height;

    ctx.clearRect( 0, 0, width, height );

    hands.forEach( hand => {

      const lm = hand.landmarks;
      const active = ( this.grab && this.grab.id === hand.id ) || !! this.orbit;

      ctx.strokeStyle = active ? 'rgba(255, 142, 66, 0.95)' : 'rgba(65, 170, 200, 0.85)';
      ctx.lineWidth = 2;

      ctx.beginPath();

      HAND_CONNECTIONS.forEach( ( [ a, b ] ) => {

        ctx.moveTo( lm[ a ].x * width, lm[ a ].y * height );
        ctx.lineTo( lm[ b ].x * width, lm[ b ].y * height );

      } );

      ctx.stroke();

      ctx.fillStyle = active ? '#ff8e42' : '#41aac8';

      for ( let i = 0; i < lm.length; i++ ) {

        const radius = ( i === HAND.THUMB_TIP || i === HAND.INDEX_TIP ) ? 3.5 : 2;

        ctx.beginPath();
        ctx.arc( lm[ i ].x * width, lm[ i ].y * height, radius, 0, Math.PI * 2 );
        ctx.fill();

      }

    } );

  }

  showStatus( text, tone ) {

    if ( ! this.dom.status ) return;

    this.dom.status.textContent = text;
    this.dom.status.dataset.tone = tone || 'info';

  }

  flash( text ) {

    this.showStatus( text, 'error' );

    if ( this.dom.panel ) {

      this.dom.panel.hidden = false;
      this.dom.panel.classList.add( 'is-error' );

      clearTimeout( this.flashTimer );
      this.flashTimer = setTimeout( () => {

        if ( ! this.active ) this.dom.panel.hidden = true;

      }, 2500 );

    }

  }

}
