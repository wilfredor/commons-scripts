/*
 * Checks on the source of webamp.js. The script draws its links straight
 * from the page, so these read the code rather than running it.
 *
 *   node test/webamp.test.js
 */
const fs = require( 'fs' );
const path = require( 'path' );
const src = fs.readFileSync( path.join( __dirname, '..', 'src', 'webamp.js' ), 'utf8' );

let pass = 0, fail = 0;
function ok( name, cond ) {
    if ( cond ) { pass++; console.log( '  ✓ ' + name ); } else { fail++; console.log( '  ✗ ' + name ); }
}

console.log( 'the links on a category page' );
const links = src.slice( src.indexOf( 'function addCategoryPlayButton()' ), src.indexOf( 'function addEntryPoints()' ) );
// Its messages and the recursive reading were there, and no link offered it
// (5 December 2026).
ok( 'a category with subcategories offers Play recursively',
    /if \( info\.subcats > 0 \) \{[\s\S]*_t\( 'play-cat-rec' \)[\s\S]*playCategoryFromUI\( pageName, \{ recursive: true \} \)/.test( links ) );
ok( 'Play and Add to playlist stay for a category with files',
    /if \( info\.files > 0 \) \{[\s\S]*'pt-webamp-play-cat'[\s\S]*'pt-webamp-add-cat'/.test( links ) );

console.log( '\n' + ( fail === 0 ? '✅ ALL PASS' : '❌ FAIL' ) + ', ' + pass + ' passed, ' + fail + ' failed' );
process.exit( fail === 0 ? 0 : 1 );
