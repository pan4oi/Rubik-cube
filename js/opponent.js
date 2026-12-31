// 3D preview of the opponent's cube. Rebuilt from the scramble and the moves they send, with no animation.

const OPPONENT_FACES = [ 'U', 'R', 'F', 'D', 'L', 'B' ];

const OPPONENT_NORMAL = {
  U: new THREE.Vector3( 0, 1, 0 ),
  D: new THREE.Vector3( 0, - 1, 0 ),
  R: new THREE.Vector3( 1, 0, 0 ),
  L: new THREE.Vector3( - 1, 0, 0 ),
  F: new THREE.Vector3( 0, 0, 1 ),
  B: new THREE.Vector3( 0, 0, - 1 ),
};

const OPPONENT_AXIS = {
  x: new THREE.Vector3( 1, 0, 0 ),
  y: new THREE.Vector3( 0, 1, 0 ),
  z: new THREE.Vector3( 0, 0, 1 ),
};

const OPPONENT_LAYER = {
  U: [ 'y', 1 ], D: [ 'y', - 1 ],
  R: [ 'x', 1 ], L: [ 'x', - 1 ],
  F: [ 'z', 1 ], B: [ 'z', - 1 ],
};

class OpponentView {

  constructor( game, canvas ) {

    this.game = game;
    this.canvas = canvas || null;
    this.cubies = [];
    this.materials = {};
    this.bodyMaterial = null;
    this.renderer = null;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera( 32, 4 / 3, 0.1, 100 );
    this.camera.position.set( 6, 6, 6 );
    this.camera.lookAt( this.scene.position );

    this.createLights();
    this.createCubies();
    this.createRenderer();

    this.reset();

  }

  createLights() {

    const holder = new THREE.Object3D();
    const ambient = new THREE.AmbientLight( 0xffffff, 0.78 );
    const front = new THREE.DirectionalLight( 0xffffff, 0.42 );
    const back = new THREE.DirectionalLight( 0xffffff, 0.22 );

    front.position.set( 1.5, 5, 3 );
    back.position.set( - 1.5, - 5, - 3 );

    holder.add( ambient );
    holder.add( front );
    holder.add( back );
    this.scene.add( holder );

  }

  createCubies() {

    const size = 0.94;
    const bodyGeometry = new THREE.BoxBufferGeometry( size, size, size );
    const stickerGeometry = new THREE.PlaneBufferGeometry( size * 0.84, size * 0.84 );

    OPPONENT_FACES.forEach( face => {
      this.materials[ face ] = new THREE.MeshLambertMaterial( { color: 0xffffff } );
    } );

    this.bodyMaterial = new THREE.MeshLambertMaterial( { color: 0x08101a } );

    for ( let x = - 1; x <= 1; x++ ) {

      for ( let y = - 1; y <= 1; y++ ) {

        for ( let z = - 1; z <= 1; z++ ) {

          if ( x === 0 && y === 0 && z === 0 ) continue;

          const group = new THREE.Object3D();
          group.add( new THREE.Mesh( bodyGeometry, this.bodyMaterial ) );

          OPPONENT_FACES.forEach( face => {

            const normal = OPPONENT_NORMAL[ face ];
            const axis = normal.x !== 0 ? 'x' : ( normal.y !== 0 ? 'y' : 'z' );
            const side = normal[ axis ];

            if ( ( axis === 'x' ? x : ( axis === 'y' ? y : z ) ) !== side ) return;

            const sticker = new THREE.Mesh( stickerGeometry, this.materials[ face ] );
            sticker.position.copy( normal ).multiplyScalar( size / 2 + 0.004 );
            sticker.lookAt( sticker.position.clone().add( normal ) );
            group.add( sticker );

          } );

          this.scene.add( group );
          this.cubies.push( {
            group: group,
            home: new THREE.Vector3( x, y, z ),
            pos: new THREE.Vector3( x, y, z ),
            spin: new THREE.Quaternion(),
          } );

        }

      }

    }

  }

  createRenderer() {

    if ( ! this.canvas ) return;

    this.renderer = new THREE.WebGLRenderer( {
      canvas: this.canvas,
      antialias: true,
      alpha: true,
    } );

    this.renderer.setPixelRatio( Math.min( window.devicePixelRatio || 1, 2 ) );
    this.renderer.setSize( 320, 240, false );
    this.renderer.setClearColor( 0x000000, 0 );

  }

  reset() {

    this.cubies.forEach( cubie => {
      cubie.pos.copy( cubie.home );
      cubie.spin.set( 0, 0, 0, 1 );
    } );

    this.place();

  }

  quarterTurn( axis, row, angle ) {

    const vector = OPPONENT_AXIS[ axis ];
    const turn = new THREE.Quaternion().setFromAxisAngle( vector, angle );

    this.cubies.forEach( cubie => {

      if ( Math.round( cubie.pos[ axis ] ) !== row ) return;

      cubie.pos.applyAxisAngle( vector, angle );
      cubie.pos.set(
        Math.round( cubie.pos.x ),
        Math.round( cubie.pos.y ),
        Math.round( cubie.pos.z )
      );
      cubie.spin.premultiply( turn );

    } );

  }

  applyMove( move ) {

    move = String( move || '' ).trim();

    const face = move.charAt( 0 );
    const layer = OPPONENT_LAYER[ face ];

    if ( ! layer ) return;

    const modifier = move.charAt( 1 );
    const turns = ( modifier === '2' ) ? 2 : 1;
    const quarter = - layer[ 1 ] * ( modifier === "'" ? - 1 : 1 );

    for ( let i = 0; i < turns; i++ ) {
      this.quarterTurn( layer[ 0 ], layer[ 1 ], quarter * Math.PI / 2 );
    }

  }

  place() {

    this.cubies.forEach( cubie => {
      cubie.group.position.copy( cubie.pos );
      cubie.group.quaternion.copy( cubie.spin );
    } );

  }

  rebuild( scramble, moves ) {

    this.reset();

    String( scramble || '' ).split( ' ' ).forEach( move => this.applyMove( move ) );
    ( moves || [] ).forEach( move => this.applyMove( move ) );

    this.place();
    this.draw();

  }

  applyColors() {

    const colors = this.game.themes.getColors() || {};

    OPPONENT_FACES.forEach( face => {
      if ( this.materials[ face ] && typeof colors[ face ] === 'number' ) {
        this.materials[ face ].color.setHex( colors[ face ] );
      }
    } );

    if ( this.bodyMaterial && typeof colors.P === 'number' ) {
      this.bodyMaterial.color.setHex( colors.P );
    }

  }

  draw() {

    if ( ! this.renderer ) return;

    this.applyColors();
    this.renderer.render( this.scene, this.camera );

  }

}
