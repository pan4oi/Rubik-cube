// 2D unfold of the opponent's 3x3 cube, rebuilt from the scramble and the moves they send.

const OPPONENT_FACES = [ 'U', 'R', 'F', 'D', 'L', 'B' ];

const OPPONENT_NORMAL = {
  U: [ 0, 1, 0 ], R: [ 1, 0, 0 ], F: [ 0, 0, 1 ],
  D: [ 0, -1, 0 ], L: [ -1, 0, 0 ], B: [ 0, 0, -1 ],
};

const OPPONENT_CELL = {
  U: ( r, c ) => [ c - 1, 1, r - 1 ],
  R: ( r, c ) => [ 1, 1 - r, 1 - c ],
  F: ( r, c ) => [ c - 1, 1 - r, 1 ],
  D: ( r, c ) => [ c - 1, -1, 1 - r ],
  L: ( r, c ) => [ -1, 1 - r, c - 1 ],
  B: ( r, c ) => [ 1 - c, 1 - r, -1 ],
};

const OPPONENT_LAYER = {
  U: [ 'y', 1 ], D: [ 'y', -1 ],
  R: [ 'x', 1 ], L: [ 'x', -1 ],
  F: [ 'z', 1 ], B: [ 'z', -1 ],
};

const OPPONENT_NET = [
  [ 'U', 1, 0 ], [ 'L', 0, 1 ], [ 'F', 1, 1 ], [ 'R', 2, 1 ], [ 'D', 1, 2 ], [ 'B', 1, 3 ],
];

function opponentRotate( vector, axis, direction ) {

  const [ x, y, z ] = vector;

  if ( axis === 'x' ) return direction > 0 ? [ x, - z, y ] : [ x, z, - y ];
  if ( axis === 'y' ) return direction > 0 ? [ z, y, - x ] : [ - z, y, x ];

  return direction > 0 ? [ - y, x, z ] : [ y, - x, z ];

}

class OpponentView {

  constructor( game, canvas ) {

    this.game = game;
    this.canvas = canvas || null;
    this.context = this.canvas ? this.canvas.getContext( '2d' ) : null;
    this.stickers = [];
    this.map = {};

    this.reset();

  }

  reset() {

    this.stickers = [];

    OPPONENT_FACES.forEach( face => {

      for ( let r = 0; r < 3; r++ ) {

        for ( let c = 0; c < 3; c++ ) {

          this.stickers.push( {
            p: OPPONENT_CELL[ face ]( r, c ),
            n: OPPONENT_NORMAL[ face ].slice(),
            color: face,
          } );

        }

      }

    } );

    this.index();

  }

  index() {

    this.map = {};

    this.stickers.forEach( sticker => {
      this.map[ sticker.p.join() + '|' + sticker.n.join() ] = sticker.color;
    } );

  }

  rebuild( scramble, moves ) {

    this.reset();

    String( scramble || '' ).split( ' ' ).forEach( move => this.applyMove( move ) );
    ( moves || [] ).forEach( move => this.applyMove( move ) );

    this.draw();

  }

  applyMove( move ) {

    move = String( move || '' ).trim();

    const face = move.charAt( 0 );
    const layer = OPPONENT_LAYER[ face ];

    if ( ! layer ) return;

    const modifier = move.charAt( 1 );
    const turns = ( modifier === '2' ) ? 2 : 1;
    const quarter = - layer[ 1 ] * ( modifier === "'" ? - 1 : 1 );
    const axisIndex = 'xyz'.indexOf( layer[ 0 ] );

    for ( let i = 0; i < turns; i++ ) {

      this.stickers.forEach( sticker => {

        if ( sticker.p[ axisIndex ] !== layer[ 1 ] ) return;

        sticker.p = opponentRotate( sticker.p, layer[ 0 ], quarter );
        sticker.n = opponentRotate( sticker.n, layer[ 0 ], quarter );

      } );

    }

    this.index();

  }

  colorAt( face, r, c ) {

    const key = OPPONENT_CELL[ face ]( r, c ).join() + '|' + OPPONENT_NORMAL[ face ].join();

    return this.map[ key ] || face;

  }

  draw() {

    const ctx = this.context;
    if ( ! ctx || ! this.canvas ) return;

    const width = this.canvas.width;
    const height = this.canvas.height;
    const cell = Math.floor( Math.min( width / 4, height / 4 ) );
    const offsetX = Math.floor( ( width - cell * 4 ) / 2 );
    const offsetY = Math.floor( ( height - cell * 4 ) / 2 );
    const colors = this.game.themes.getColors() || {};
    const small = cell / 3;
    const gap = Math.max( 1, Math.round( small * 0.08 ) );

    ctx.clearRect( 0, 0, width, height );

    OPPONENT_NET.forEach( ( [ face, nx, ny ] ) => {

      for ( let r = 0; r < 3; r++ ) {

        for ( let c = 0; c < 3; c++ ) {

          const hex = colors[ this.colorAt( face, r, c ) ];

          ctx.fillStyle = ( typeof hex === 'number' )
            ? '#' + hex.toString( 16 ).padStart( 6, '0' )
            : '#9ca3af';

          const x = offsetX + nx * cell + c * small + gap / 2;
          const y = offsetY + ny * cell + r * small + gap / 2;
          const size = small - gap;

          if ( ctx.roundRect ) {
            ctx.beginPath();
            ctx.roundRect( x, y, size, size, Math.max( 2, small * 0.16 ) );
            ctx.fill();
          } else {
            ctx.fillRect( x, y, size, size );
          }

        }

      }

    } );

  }

}
