<?php
/**
 * Disposable CI only: load the actual pinned WordPress PHP connector.
 * Replace WordPress option APIs and forward the exact signed request over
 * loopback HTTP to the real Supercharged route. No production network or
 * credentials, no reimplementation of request signing/receipt validation.
 */
define( 'ABSPATH', __DIR__ );
$input = json_decode( stream_get_contents( STDIN ), true );
if ( ! is_array( $input ) || ! isset( $input['url'], $input['source'] ) ||
     ! preg_match( '~^http://127\.0\.0\.1:[1-9][0-9]{0,4}/api/tzfd/v1/bookings$~D', $input['url'] ) ) {
    exit( 2 );
}
$source = realpath( $input['source'] );
if ( false === $source ) { exit( 2 ); }
$options = array();
$wire = array( 'transportStatus' => null, 'key' => null, 'nonce' => null, 'committedId' => null );
function get_option( $name, $default = false ) { global $options; return $options[ $name ] ?? $default; }
function add_option( $name, $value, $deprecated = '', $autoload = true ) { global $options; if ( isset( $options[ $name ] ) ) { return false; } $options[ $name ] = $value; return true; }
function wp_json_encode( $value ) { return json_encode( $value ); }
function is_wp_error( $value ) { return false; }
function wp_remote_retrieve_response_code( $value ) { return $value['status']; }
function wp_remote_retrieve_body( $value ) { return $value['body']; }
function wp_remote_retrieve_header( $value, $key ) { return $value['headers'][ $key ] ?? ''; }
function wp_safe_remote_post( $url, $args ) {
    global $input, $wire;
    if ( 'https://titanzero.pro/api/tzfd/v1/bookings' !== $url || 0 !== $args['redirection'] ||
         true !== $args['sslverify'] || null !== $wire['transportStatus'] ) { exit( 3 ); }
    $headers = array();
    foreach ( $args['headers'] as $name => $value ) {
        if ( preg_match( '/[\r\n]/', $name . $value ) ) { exit( 3 ); }
        $headers[] = $name . ': ' . $value;
    }
    $context = stream_context_create( array( 'http' => array(
        'method' => 'POST', 'header' => implode( "\r\n", $headers ), 'content' => $args['body'],
        'ignore_errors' => true, 'follow_location' => 0, 'max_redirects' => 0, 'timeout' => 12,
    ) ) );
    $body = @file_get_contents( $input['url'], false, $context, 0, 8193 );
    if ( false === $body || strlen( $body ) > 8192 || empty( $http_response_header[0] ) ||
         ! preg_match( '~^HTTP/\S+ ([0-9]{3})~', $http_response_header[0], $match ) ) { exit( 4 ); }
    $status = (int) $match[1];
    $reply = array();
    foreach ( array_slice( $http_response_header, 1 ) as $header ) {
        $parts = explode( ':', $header, 2 );
        if ( 2 === count( $parts ) ) { $reply[ strtolower( trim( $parts[0] ) ) ] = trim( $parts[1] ); }
    }
    $sent = json_decode( $args['body'], true );
    $wire['key'] = $sent['idempotency_key'] ?? null;
    $wire['nonce'] = $args['headers']['X-TZFD-Nonce'] ?? null;
    $wire['transportStatus'] = $status;
    if ( 200 === $status ) {
        $decoded = json_decode( $body, true );
        $wire['committedId'] = $decoded['booking']['id'] ?? null;
    }
    // Discard the acknowledgement only after receiving the real committed reply.
    if ( 'lost' === $input['mode'] ) { return array( 'status' => 503, 'body' => '', 'headers' => array() ); }
    if ( 'tamper' === $input['mode'] ) { $reply['x-tzfd-signature'] = 'invalid'; }
    return array( 'status' => $status, 'body' => $body, 'headers' => $reply );
}
require_once $source . '/includes/class-tzsem-connected-booking.php';
$options[ TZSEM_AI_Pairing::SITE_OPTION ] = $input['site'];
if ( ! isset( $input['paired'] ) || true === $input['paired'] ) {
    $options[ TZSEM_Central_Tenant::OPTION ] = array( 'v' => 1, 'site_id' => $input['site'],
        'company_uuid' => $input['company'], 'expires_at' => time() + 3600, 'operations' => array( 'hosted.request' ),
        'pairing_origin' => 'https://titanzero.pro' );
    $options[ TZSEM_Central_Tenant::SECRET_OPTION ] = $input['secret'];
}
$options[ TZSEM_Connected_Booking::KEY_OPTION ] = $input['identity'];
$mapping = array( 'local_company_id' => 1, 'company_uuid' => $input['company'], 'calendar_id' => $input['calendar'],
    'field' => 'fieldname1', 'services' => array( 'service-a' => $input['service'] ), 'name_field' => 'fieldname2',
    'timezone' => 'UTC' );
$params = array( 'apps' => array( array( 'field' => 'fieldname1', 'sid' => 'service-a', 'quant' => 1,
    'date' => $input['day'], 'slot' => '10:00/11:00', 'price' => 1 ) ), 'fieldname2' => 'Synthetic customer' );
// Synthetic wire fixture has an explicit 60-minute reviewed service; the installed route derives this from its scoped form.
$result = TZSEM_Connected_Booking::submit( $mapping, 7, 1, $params, 'wire@example.test', null, array( 'service-a' => 60 ) );
echo json_encode( array_merge( $wire, array( 'result' => $result, 'identity' => $options[ TZSEM_Connected_Booking::KEY_OPTION ] ) ) );
