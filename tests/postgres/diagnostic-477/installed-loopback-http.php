<?php
/** Test-only MU fixture. Never included in the Scheduling plugin ZIP. */
if ( ! defined( 'ABSPATH' ) ) { exit; }
if ( ! function_exists( 'tzfd_pilot_transport' ) ) {
function tzfd_pilot_transport( $loop, &$count, &$seen ) {
    if ( ! is_string( $loop ) || ! preg_match( '~^http://127\\.0\\.0\\.1:[1-9][0-9]{0,4}/api/tzfd/v1/bookings$~D', $loop ) ) {
        throw new RuntimeException( 'Unsafe disposable relay destination.' );
    }
$origin = substr( $loop, 0, -strlen( '/api/tzfd/v1/bookings' ) );
$routes = array(
    '/api/tzfd/pair' => 'POST',
    '/api/tzfd/entitlements' => 'GET',
    '/api/tzfd/v1/booking-catalogue' => 'POST',
    '/api/tzfd/v1/booking-availability' => 'POST',
    '/api/tzfd/v1/bookings' => 'POST',
);
add_filter( 'pre_http_request', function ( $pre, $args, $url ) use ( $origin, $routes, &$count, &$seen ) {
    foreach ( $routes as $path => $method ) {
        if ( $url === $origin . $path && $method === $args['method'] ) { return $pre; } // Exact disposable nested request only.
        if ( $url !== 'https://titanzero.pro' . $path ) { continue; }
        if ( $method !== $args['method'] || 0 !== $args['redirection'] || true !== $args['sslverify'] ) {
            return new WP_Error( 'pilot_egress_denied', 'Disposable test denies unsafe request.' );
        }
        $count++;
        $seen[] = $path;
        $forward = array(
            'method' => $method, 'headers' => $args['headers'], 'timeout' => 8,
            'redirection' => 0, 'limit_response_size' => 65536,
        );
        if ( 'POST' === $method ) { $forward['body'] = $args['body']; }
        return wp_remote_request( $origin . $path, $forward );
    }
    return new WP_Error( 'pilot_egress_denied', 'Disposable fixture denies unlisted egress.' );
}, PHP_INT_MIN, 3 );

}
}
$tzfd_pilot_public = '1' === getenv( 'TZFD_PILOT_PUBLIC' );
$tzfd_pilot_local = '1' === (string) get_option( 'tzfd_pilot_local_phase', '' );
$tzfd_pilot_cli = defined( 'WP_CLI' ) && WP_CLI && 'joint' === getenv( 'TZFD_PILOT_NATIVE' );
if ( $tzfd_pilot_public || ( $tzfd_pilot_cli && $tzfd_pilot_local ) ) {
    if ( ! preg_match( '~^/tmp/477-wp-pilot\\.[A-Za-z0-9]+/wp/$~D', ABSPATH ) ) { throw new RuntimeException( 'Not a disposable installed WP fixture' ); }
    if ( $tzfd_pilot_local ) {
        add_filter( 'http_request_args', static function ( $args ) { update_option( 'tzfd_pilot_local_http_attempts', 1 + (int) get_option( 'tzfd_pilot_local_http_attempts', 0 ), false ); return $args; }, PHP_INT_MIN, 1 );
        add_filter( 'tzsem_ai_connector_transport', static function () { update_option( 'tzfd_pilot_local_transport_attempts', 1 + (int) get_option( 'tzfd_pilot_local_transport_attempts', 0 ), false ); return new WP_Error( 'pilot_local_transport_denied', 'Disposable local test denies Titan transport.' ); }, PHP_INT_MIN, 1 );
        add_filter( 'pre_http_request', static function () { return new WP_Error( 'pilot_local_egress_denied', 'Disposable local test denies all HTTP egress.' ); }, PHP_INT_MIN, 3 );
    } else {
        $tzfd_pilot_count = 0;
        $tzfd_pilot_seen = array();
        tzfd_pilot_transport( getenv( 'TZFD_PILOT_LOOPBACK' ), $tzfd_pilot_count, $tzfd_pilot_seen );
    }
    // Detect unwanted local customer notification attempts without actually sending mail.
    add_filter( 'pre_wp_mail', static function () {
        update_option( 'tzfd_pilot_mail_attempts', 1 + (int) get_option( 'tzfd_pilot_mail_attempts', 0 ), false );
        return false;
    } );
}
