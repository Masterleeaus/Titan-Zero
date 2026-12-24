<?php
// Test-only WP-CLI entry point; never installed with the plugin.
function tzfd_pilot_assert( $ok, $message ) {
    if ( ! $ok ) { WP_CLI::error( $message ); }
}
$slug = 'titan-zero-scheduling-enquiries-manager';
$main = $slug . '/' . $slug . '.php';
tzfd_pilot_assert( in_array( $main, get_option( 'active_plugins', array() ), true ), 'Exact ZIP plugin not active.' );
tzfd_pilot_assert( shortcode_exists( 'tzsem_enquiry_form' ), 'Installed public enquiry route is unavailable.' );
$root = WP_PLUGIN_DIR . '/' . $slug;
require_once $root . '/includes/class-tzsem-tables.php';
require_once $root . '/includes/class-tzsem-connected-booking.php';
require_once $root . '/includes/class-tzsem-connected-booking-admin.php';
tzfd_pilot_assert( str_starts_with( (new ReflectionClass( 'TZSEM_Connected_Booking' ))->getFileName(), $root . '/' ), 'Connector not loaded from installed ZIP.' );

// Same strict relay helper is used by the disposable public HTTP server.
if ( ! function_exists( 'tzfd_pilot_transport' ) ) { require_once __DIR__ . '/installed-loopback-http.php'; }
$count = 0;
$seen = array();
tzfd_pilot_transport( getenv( 'TZFD_PILOT_LOOPBACK' ), $count, $seen );

$mode = getenv( 'TZFD_PILOT_NATIVE' );
$input = null;
if ( 'joint' === $mode ) {
    $input = json_decode( stream_get_contents( STDIN ), true );
    tzfd_pilot_assert( is_array( $input ) && in_array( $input['phase'] ?? null, array( 'pair', 'pair_replay', 'pair_wrong_company', 'map', 'lost', 'retry', 'wrong_company', 'wrong_site', 'expired', 'revoked', 'disconnect', 'local_count' ), true ) &&
        'frontdesk-installed-pilot' === ( $input['site'] ?? null ) &&
        preg_match( '/^[a-f0-9]{64}$/D', $input['secret'] ?? '' ) &&
        preg_match( '/^\\d{4}-\\d{2}-\\d{2}$/D', $input['day'] ?? '' ), 'Invalid disposable fixture input.' );
    foreach ( array( 'company', 'calendar', 'service' ) as $field ) {
        tzfd_pilot_assert( TZSEM_Central_Tenant::is_company_uuid( $input[$field] ?? null ), 'Invalid disposable fixture mapping.' );
    }
}
$site = $input['site'] ?? '11111111-1111-4111-8111-111111111111';
$co = $input['company'] ?? '22222222-2222-4222-8222-222222222222';
if ( null === $input ) {
    // Earlier transport-only smoke fixture, not actual pairing evidence. Use independent synthetic state.
    update_option( TZSEM_AI_Pairing::SITE_OPTION, $site, false );
    update_option( TZSEM_Central_Tenant::OPTION, array( 'v' => 1, 'site_id' => $site, 'company_uuid' => $co,
        'expires_at' => time() + 3600, 'operations' => array( 'hosted.request' ), 'pairing_origin' => 'https://titanzero.pro' ), false );
    update_option( TZSEM_Central_Tenant::SECRET_OPTION, bin2hex( random_bytes( 32 ) ), false );
} elseif ( in_array( $input['phase'], array( 'pair', 'pair_replay', 'pair_wrong_company' ), true ) ) {
    $before = get_option( TZSEM_Central_Tenant::OPTION, null );
    if ( 'pair' === $input['phase'] ) {
        TZSEM_Central_Tenant::disconnect();
        update_option( TZSEM_AI_Pairing::SITE_OPTION, $site, false );
    }
    tzfd_pilot_assert( is_string( $input['code'] ?? null ), 'Disposable pairing code missing.' );
    add_filter( 'tzsem_central_site_secret', static function () use ( $input ) { return $input['secret']; } );
    $_SERVER['REQUEST_METHOD'] = 'POST';
    $_POST = array( 'pairing_code' => $input['code'], '_wpnonce' => wp_create_nonce( TZSEM_AI_Services_Page::CONNECTOR_NONCE ) );
    $_REQUEST = $_POST;
    // Exercise the actual owner capability, POST nonce and dashboard handler. Stop only its final redirect.
    $redirected = false;
    add_filter( 'wp_redirect', static function () { throw new RuntimeException( 'pilot_redirect' ); } );
    try { TZSEM_AI_Services_Page::handle_connect(); }
    catch ( RuntimeException $e ) { $redirected = 'pilot_redirect' === $e->getMessage(); }
    tzfd_pilot_assert( $redirected, 'Owner pairing handler did not redirect.' );
    $current = get_option( TZSEM_Central_Tenant::OPTION, null );
    if ( 'pair' === $input['phase'] ) {
        $resolved = TZSEM_Central_Tenant::resolve( $site );
        $check = TZSEM_Central_Entitlements::last_check();
        tzfd_pilot_assert( ! empty( $resolved['ok'] ) && $co === $resolved['company_uuid'] &&
            'https://titanzero.pro' === ( $current['pairing_origin'] ?? null ) &&
            'ok' === $check['status'] && 'free' === $check['plan_level'] && true === $check['signature_verified'] &&
            array( '/api/tzfd/pair', '/api/tzfd/entitlements' ) === $seen, 'Actual signed pairing or Free plan check failed.' );
    } else {
        tzfd_pilot_assert( $before === $current && array( '/api/tzfd/pair' ) === $seen, 'Refused pairing changed the current binding.' );
    }
    echo wp_json_encode( array( 'status' => 'pairing_checked' ) ), PHP_EOL;
    exit;
}


global $wpdb;
$table = $wpdb->prefix . TZSEM_Tables::BOOKINGS;
$count_rows = static function () use ( $wpdb, $table ) {
    $value = $wpdb->get_var( $wpdb->prepare( 'SELECT COUNT(*) FROM %i', $table ) );
    tzfd_pilot_assert( null !== $value, 'Installed booking table unavailable.' );
    return (int) $value;
};
if ( null !== $input && 'map' === $input['phase'] ) {
    $form = $wpdb->get_row( $wpdb->prepare( 'SELECT id,form_structure,cu_user_email_field FROM %i WHERE id=1 AND company_id=1', $wpdb->prefix . TZSEM_Tables::FORMS ), ARRAY_A );
    tzfd_pilot_assert( is_array( $form ) && 0 === $count_rows(), 'Disposable mapping requires an empty form.' );
    $parsed = json_decode( $form['form_structure'], true );
    tzfd_pilot_assert( is_array( $parsed[0] ?? null ), 'Missing disposable form structure.' );
    foreach ( $parsed[0] as &$field ) {
        if ( 'fapp' === ( $field['ftype'] ?? null ) ) {
            $field['services'] = array( array( 'name'=>'Synthetic clean', 'price'=>0, 'duration'=>60, 'capacity'=>1, 'pb'=>0, 'pa'=>0, 'ohindex'=>0, 'idx'=>'pilot-service' ) );
        }
    }
    unset( $field );
    // Explicit fresh synthetic form configuration, never a CAPTCHA bypass on a live site.
    $wpdb->update( $wpdb->prefix . TZSEM_Tables::FORMS, array( 'form_structure'=>wp_json_encode( $parsed ), 'cv_enable_captcha'=>'false' ), array( 'id'=>1, 'company_id'=>1 ) );
    update_option( 'tzsem_intake_mode_1', 'instant', false );
    $form['form_structure'] = wp_json_encode( $parsed );
    $_SERVER['REQUEST_METHOD'] = 'POST';
    $_POST = array(
        '_wpnonce'=>wp_create_nonce( TZSEM_Connected_Booking_Admin::SLUG ), 'form_id'=>'1',
        'review_save'=>'1', 'form_revision'=>TZSEM_Connected_Booking::form_revision( $form ),
        'acknowledge'=>'1', 'calendar'=>$input['calendar'], 'name'=>'name', 'phone'=>'',
        'service'=>array( 'pilot-service'=>$input['service'] ),
    );
    $_REQUEST = $_POST;
    // WP-CLI eval-file does not guarantee the admin template functions are loaded.
    if ( ! function_exists( 'submit_button' ) ) { require_once ABSPATH . 'wp-admin/includes/template.php'; }
    ob_start();
    TZSEM_Connected_Booking_Admin::render();
    ob_end_clean();
    $map = TZSEM_Connected_Booking::validated_mapping( $wpdb, 1 );
    tzfd_pilot_assert( is_array( $map ) && $map['company_uuid'] === $co && $map['calendar_id'] === $input['calendar'] &&
        $map['services'] === array( 'pilot-service'=>$input['service'] ) && array( '/api/tzfd/v1/booking-catalogue' ) === $seen, 'Actual reviewed mapping failed.' );
    $page = wp_insert_post( array( 'post_type'=>'page', 'post_status'=>'publish', 'post_title'=>'Synthetic connected pilot', 'post_content'=>'[TZSEM_SCHEDULING id="1"]' ) );
    tzfd_pilot_assert( is_int( $page ) && $page > 0, 'Disposable public page could not be created.' );
    update_option( 'tzfd_pilot_mail_attempts', 0, false );
    echo wp_json_encode( array( 'status'=>'mapped', 'page'=>$page ) ), PHP_EOL;
    exit;
}
if ( null !== $input && 'local_count' === $input['phase'] ) {
    echo wp_json_encode( array( 'bookings'=>$count_rows(), 'mail_attempts'=>(int) get_option( 'tzfd_pilot_mail_attempts', 0 ) ) ), PHP_EOL;
    exit;
}
if ( null !== $input && 'disconnect' === $input['phase'] ) {
    tzfd_pilot_assert( TZSEM_Central_Tenant::disconnect(), 'Fixture disconnect failed.' );
    tzfd_pilot_assert( empty( TZSEM_Central_Tenant::resolve( $site )['ok'] ) && 0 === $count, 'Disconnect must not create hosted effects.' );
    echo wp_json_encode( array( 'status'=>'disconnected' ) ), PHP_EOL;
    exit;
}
$before = $count_rows();
$mapping = null === $input ? array(
    'local_company_id' => 1, 'company_uuid' => $co, 'calendar_id' => '33333333-3333-4333-8333-333333333333',
    'field' => 'fieldname1', 'services' => array( 'service-a' => '44444444-4444-4444-8444-444444444444' ),
    'name_field' => 'fieldname2', 'timezone' => 'UTC',
) : TZSEM_Connected_Booking::validated_mapping( $wpdb, 1 );
tzfd_pilot_assert( is_array( $mapping ), 'Reviewed mapping unavailable.' );
$phase = $input['phase'] ?? '';
$original_site = get_option( TZSEM_AI_Pairing::SITE_OPTION );
$original_binding = get_option( TZSEM_Central_Tenant::OPTION );
try {
    if ( 'wrong_company' === $phase ) { $mapping['company_uuid'] = $input['company_wrong']; }
    if ( 'wrong_site' === $phase ) { update_option( TZSEM_AI_Pairing::SITE_OPTION, 'wrong-pilot-site', false ); }
    if ( 'expired' === $phase ) {
        $expired = $original_binding; $expired['expires_at'] = time() - 1;
        update_option( TZSEM_Central_Tenant::OPTION, $expired, false );
    }
    $name = null === $input ? 'fieldname2' : 'name';
    $service = null === $input ? 'service-a' : 'pilot-service';
    $result = TZSEM_Connected_Booking::submit( $mapping, null === $input ? 7 : 1, 1, array(
        'apps' => array( array( 'field'=>'fieldname1', 'sid'=>$service, 'quant'=>1, 'date'=>$input['day'] ?? '2027-02-06', 'slot'=>'10:00/11:00' ) ),
        $name=>'Synthetic customer',
    ), 'wire@example.test' );
} finally {
    if ( 'wrong_site' === $phase ) { update_option( TZSEM_AI_Pairing::SITE_OPTION, $original_site, false ); }
    if ( 'expired' === $phase ) { update_option( TZSEM_Central_Tenant::OPTION, $original_binding, false ); }
}
$expected = null !== $input && 'retry' === $input['phase'] ? 'confirmed' : 'unconfirmed';
tzfd_pilot_assert( ( in_array( $phase, array( 'wrong_company', 'wrong_site', 'expired' ), true ) ? 0 : 1 ) === $count && $expected === ( $result['status'] ?? null ), 'Unexpected installed connector outcome.' );
tzfd_pilot_assert( $before === $count_rows(), 'Unexpected local booking write.' );
if ( null === $input ) {
    WP_CLI::success( 'Installed booking connector used WordPress HTTP transport; unconfirmed, zero local booking rows.' );
} else {
    echo wp_json_encode( $result ), PHP_EOL;
}
