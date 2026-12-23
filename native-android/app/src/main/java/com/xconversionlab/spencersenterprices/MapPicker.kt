package com.xconversionlab.spencersenterprices

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.location.Geocoder
import android.location.Location
import android.location.LocationManager
import android.os.CancellationSignal
import android.os.SystemClock
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.LocationOn
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import java.net.URLEncoder
import kotlinx.coroutines.withContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.sinh

private data class MapPoint(val lat: Double, val lng: Double)
private data class TileSpec(val url: String, val left: Float, val top: Float)

data class ReverseGeocodedAddress(
    val street: String,
    val area: String,
    val city: String,
    val fullAddress: String,
)

private fun project(point: MapPoint, zoom: Int): Pair<Double, Double> {
    val scale = 256.0 * 2.0.pow(zoom.toDouble())
    val latitude = point.lat.coerceIn(-85.05112878, 85.05112878)
    val sin = kotlin.math.sin(latitude * PI / 180.0)
    val x = ((point.lng + 180.0) / 360.0) * scale
    val y = (0.5 - ln((1.0 + sin) / (1.0 - sin)) / (4.0 * PI)) * scale
    return x to y
}

private fun unproject(x: Double, y: Double, zoom: Int): MapPoint {
    val scale = 256.0 * 2.0.pow(zoom.toDouble())
    val lng = (x / scale) * 360.0 - 180.0
    val n = PI - (2.0 * PI * y) / scale
    val lat = (180.0 / PI) * atan(sinh(n))
    return MapPoint(lat.coerceIn(-85.05112878, 85.05112878), lng.coerceIn(-180.0, 180.0))
}

private fun visibleTiles(center: MapPoint, zoom: Int, widthDp: Float, heightDp: Float): List<TileSpec> {
    val (centerX, centerY) = project(center, zoom)
    val leftWorld = centerX - widthDp / 2.0
    val topWorld = centerY - heightDp / 2.0
    val firstX = floor(leftWorld / 256.0).toInt()
    val firstY = floor(topWorld / 256.0).toInt()
    val columns = ceil(widthDp / 256.0).toInt() + 1
    val rows = ceil(heightDp / 256.0).toInt() + 1
    val count = 2.0.pow(zoom.toDouble()).toInt()
    val result = mutableListOf<TileSpec>()
    for (row in 0 until rows) {
        for (column in 0 until columns) {
            val rawX = firstX + column
            val y = firstY + row
            if (y < 0 || y >= count) continue
            val x = ((rawX % count) + count) % count
            result += TileSpec(
                url = "https://tile.openstreetmap.org/$zoom/$x/$y.png",
                left = (rawX * 256.0 - leftWorld).toFloat(),
                top = (y * 256.0 - topWorld).toFloat(),
            )
        }
    }
    return result
}

@Composable
private fun MapTile(url: String, left: Float, top: Float) {
    val context = LocalContext.current
    var bitmap by remember(url) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(url) {
        bitmap = loadTile(context, url)
    }
    if (bitmap != null) {
        Image(
            bitmap = bitmap!!,
            contentDescription = null,
            modifier = Modifier.offset(x = left.dp, y = top.dp).size(256.dp),
        )
    } else {
        Box(Modifier.offset(x = left.dp, y = top.dp).size(256.dp).background(Color(0xFFE6EDF2)))
    }
}

private suspend fun loadTile(context: Context, url: String): ImageBitmap? = withContext(Dispatchers.IO) {
    val cacheDir = File(context.cacheDir, "openstreetmap-tiles").apply { mkdirs() }
    val fileName = url.substringAfterLast('/').removeSuffix(".png").let { segment ->
        val parts = url.removeSuffix(".png").split("/")
        parts.takeLast(3).joinToString("_") + "_" + segment + ".png"
    }
    val cached = File(cacheDir, fileName)
    val isFresh = cached.exists() && System.currentTimeMillis() - cached.lastModified() < 7L * 24 * 60 * 60 * 1000
    if (!isFresh) {
        try {
            val connection = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 8000
                readTimeout = 10000
                setRequestProperty("User-Agent", "SpencersEnterprices-Android/1.0")
                setRequestProperty("Accept", "image/png")
                setRequestProperty("Accept-Encoding", "identity")
            }
            connection.inputStream.use { input ->
                val temp = File(cacheDir, "$fileName.tmp")
                temp.outputStream().use { output -> input.copyTo(output) }
                if (temp.length() > 0) {
                    if (cached.exists()) cached.delete()
                    temp.renameTo(cached)
                }
            }
            connection.disconnect()
        } catch (_: Exception) {
            // Use a previously cached tile when the device is offline.
        }
    }
    BitmapFactory.decodeFile(cached.absolutePath)?.asImageBitmap()
}

private data class LocationSearchResult(val title: String, val point: MapPoint)

internal fun validDeliveryPin(latitude: Double, longitude: Double): Boolean =
    latitude.isFinite() && longitude.isFinite() && latitude in -85.05112878..85.05112878 &&
        longitude in -180.0..180.0 && (latitude != 0.0 || longitude != 0.0)

@SuppressLint("MissingPermission")
private suspend fun currentFix(context: Context, manager: LocationManager, provider: String): Location? =
    withTimeoutOrNull(8000L) {
        suspendCancellableCoroutine<Location?> { continuation ->
            val signal = CancellationSignal()
            continuation.invokeOnCancellation { signal.cancel() }
            try {
                LocationManagerCompat.getCurrentLocation(manager, provider, signal, context.mainExecutor) { location ->
                    if (continuation.isActive) continuation.resume(location)
                }
            } catch (_: Exception) {
                if (continuation.isActive) continuation.resume(null)
            }
        }
    }

@Composable
fun MapPickerScreen(
    initialLatitude: Double,
    initialLongitude: Double,
    initialQuery: String,
    onCancel: () -> Unit,
    onConfirm: (Double, Double) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val hasSavedPin = validDeliveryPin(initialLatitude, initialLongitude)
    var center by remember {
        mutableStateOf(if (hasSavedPin) MapPoint(initialLatitude, initialLongitude) else MapPoint(13.0827, 80.2707))
    }
    var zoom by remember { mutableIntStateOf(if (hasSavedPin) 17 else 11) }
    var locationChosen by remember { mutableStateOf(hasSavedPin) }
    var locating by remember { mutableStateOf(false) }
    var locationJob by remember { mutableStateOf<Job?>(null) }
    var message by remember { mutableStateOf(if (hasSavedPin) "Adjust the pin if needed." else "Search for your address or use your current location.") }
    var searchOpen by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf(initialQuery) }
    var searching by remember { mutableStateOf(false) }
    var results by remember { mutableStateOf(emptyList<LocationSearchResult>()) }
    var searchError by remember { mutableStateOf("") }
    var searchJob by remember { mutableStateOf<Job?>(null) }

    fun stopLocation() {
        locationJob?.cancel()
        locating = false
    }

    fun permissionGranted() =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    fun locateWithPermission() {
        locationJob?.cancel()
        locating = true
        message = "Finding your current location…"
        locationJob = scope.launch {
            try {
                val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                if (!LocationManagerCompat.isLocationEnabled(manager)) {
                    message = "Switch on device location in Settings, then try again."
                    return@launch
                }
                val fine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                val providers = listOfNotNull(
                    LocationManager.GPS_PROVIDER.takeIf { fine && manager.isProviderEnabled(it) },
                    LocationManager.NETWORK_PROVIDER.takeIf { manager.isProviderEnabled(it) },
                )
                var fix: Location? = null
                for (provider in providers) {
                    val candidate = currentFix(context, manager, provider)
                    if (candidate != null && validDeliveryPin(candidate.latitude, candidate.longitude)) {
                        fix = candidate
                        if (candidate.hasAccuracy() && candidate.accuracy <= 100f) break
                    }
                }
                if (fix == null) {
                    fix = providers.mapNotNull { provider -> runCatching { manager.getLastKnownLocation(provider) }.getOrNull() }
                        .filter { SystemClock.elapsedRealtimeNanos() - it.elapsedRealtimeNanos in 0L..120_000_000_000L }
                        .filter { validDeliveryPin(it.latitude, it.longitude) }
                        .minByOrNull { if (it.hasAccuracy()) it.accuracy else Float.MAX_VALUE }
                }
                val location = fix
                if (location != null) {
                    center = MapPoint(location.latitude, location.longitude)
                    zoom = 17
                    locationChosen = true
                    message = if (location.hasAccuracy() && location.accuracy > 100f)
                        "Approximate location found. Move the pin to your exact doorway."
                    else "Location found. Check the pin is at your doorstep."
                } else {
                    message = "Location unavailable. Try outdoors, enable precise location, or search for your address."
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                message = "Could not find your location. Check permissions or search for your address."
            } finally {
                locating = false
            }
        }
    }

    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
        if (grants.values.any { it } || permissionGranted()) locateWithPermission()
        else {
            locating = false
            message = "Allow location in Android app settings, or search and move the pin manually."
        }
    }

    fun choosePoint(point: MapPoint) {
        stopLocation()
        center = point
        zoom = 17
        locationChosen = true
        message = "Move the map to place the pin on your entrance."
    }

    fun searchAddress() {
        val lookup = query.trim()
        if (lookup.length < 3) return
        searchJob?.cancel()
        searching = true
        searchError = ""
        results = emptyList()
        searchJob = scope.launch {
            try {
                val found = withContext(Dispatchers.IO) {
                    val encoded = URLEncoder.encode(lookup, "UTF-8")
                    val response = nativeApiRequest("/api/native/geocode/search?q=$encoded", "GET")
                    val items = response.optJSONArray("results")
                    if (items == null) emptyList() else (0 until items.length()).mapNotNull { index ->
                        val item = items.optJSONObject(index) ?: return@mapNotNull null
                        val lat = item.optDouble("latitude")
                        val lng = item.optDouble("longitude")
                        if (validDeliveryPin(lat, lng)) LocationSearchResult(item.optString("displayName"), MapPoint(lat, lng)) else null
                    }
                }
                results = found
                if (found.isEmpty()) searchError = "No matching addresses. Try your locality, city or pincode."
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                searchError = "Search is unavailable. Use your current location or move the map manually."
            } finally {
                searching = false
            }
        }
    }

    androidx.activity.compose.BackHandler(onBack = onCancel)

    Column(Modifier.fillMaxSize().background(Paper).navigationBarsPadding().padding(horizontal = 14.dp, vertical = 8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onCancel) { Icon(Icons.Filled.ArrowBack, contentDescription = "Back", tint = Navy) }
            Column(Modifier.weight(1f)) {
                Text("DELIVERY LOCATION", color = Blue, fontWeight = FontWeight.ExtraBold, fontSize = 9.sp, letterSpacing = 1.5.sp)
                Text("Pin your doorstep", color = Navy, fontWeight = FontWeight.ExtraBold, fontSize = 21.sp)
            }
        }
        OutlinedButton(onClick = { stopLocation(); searchOpen = true }, modifier = Modifier.fillMaxWidth().height(48.dp)) {
            Text("Search address or pincode", fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(6.dp))
        BoxWithConstraints(
            Modifier.fillMaxWidth().weight(1f).clip(RoundedCornerShape(18.dp)).background(Color(0xFFE6EDF2)),
        ) {
            val tiles = remember(center, zoom, maxWidth, maxHeight) {
                visibleTiles(center, zoom, maxWidth.value, maxHeight.value)
            }
            Box(
                Modifier.fillMaxSize().pointerInput(Unit) {
                    var pinch = 1f
                    detectTransformGestures { _, pan, scale, _ ->
                        stopLocation()
                        val (worldX, worldY) = project(center, zoom)
                        if (pan.x != 0f || pan.y != 0f) {
                            center = unproject(worldX - pan.x / density, worldY - pan.y / density, zoom)
                        }
                        if (scale != 1f) {
                            pinch *= scale
                            if (pinch >= 1.35f) { zoom = (zoom + 1).coerceAtMost(19); pinch = 1f }
                            else if (pinch <= .74f) { zoom = (zoom - 1).coerceAtLeast(5); pinch = 1f }
                        }
                        if (zoom >= 15) locationChosen = true
                        message = if (zoom < 15) "Zoom in to street level to select your doorway." else "Place the pin on your doorstep."
                    }
                },
            ) {
                tiles.forEach { tile -> key(tile.url) { MapTile(tile.url, tile.left, tile.top) } }
                Column(Modifier.align(Alignment.Center).offset(y = (-18).dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Filled.LocationOn, contentDescription = "Delivery pin", tint = Color(0xFF087FCE), modifier = Modifier.size(47.dp))
                    Surface(color = Navy, shape = RoundedCornerShape(50)) {
                        Text("DELIVER HERE", color = Color.White, fontSize = 9.sp, fontWeight = FontWeight.ExtraBold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp))
                    }
                }
            }
            Column(
                Modifier.align(Alignment.TopEnd).padding(8.dp).width(52.dp).clip(RoundedCornerShape(12.dp))
                    .background(Color.White).border(1.dp, Line, RoundedCornerShape(12.dp)),
            ) {
                IconButton(onClick = { stopLocation(); zoom = (zoom + 1).coerceAtMost(19) }, enabled = zoom < 19, modifier = Modifier.size(52.dp)) {
                    Icon(Icons.Filled.Add, "Zoom in", tint = Navy)
                }
                Divider(color = Line)
                IconButton(onClick = { stopLocation(); zoom = (zoom - 1).coerceAtLeast(5) }, enabled = zoom > 5, modifier = Modifier.size(52.dp)) {
                    Icon(Icons.Filled.Remove, "Zoom out", tint = Navy)
                }
            }
            Surface(Modifier.align(Alignment.BottomEnd).padding(6.dp), color = Color.White.copy(alpha = .92f), shape = RoundedCornerShape(5.dp)) {
                Text("© OpenStreetMap contributors", fontSize = 9.sp, color = Ink, modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp))
            }
        }

        Spacer(Modifier.height(6.dp))
        Text(message, color = Blue, fontSize = 12.sp, maxLines = 3, lineHeight = 16.sp)
        Spacer(Modifier.height(6.dp))
        OutlinedButton(
            onClick = {
                if (permissionGranted()) locateWithPermission()
                else {
                    locating = true
                    permissionLauncher.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
                }
            },
            enabled = !locating,
            modifier = Modifier.fillMaxWidth().height(48.dp),
            shape = RoundedCornerShape(14.dp),
        ) {
            Icon(Icons.Filled.MyLocation, contentDescription = null, tint = Blue)
            Text(if (locating) "Locating…" else "Use my location", modifier = Modifier.padding(start = 8.dp), fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(6.dp))
        Button(
            onClick = { stopLocation(); onConfirm(center.lat, center.lng) },
            enabled = locationChosen && zoom >= 15 && !locating && validDeliveryPin(center.lat, center.lng),
            modifier = Modifier.fillMaxWidth().height(53.dp),
            shape = RoundedCornerShape(15.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Navy),
        ) { Text("Confirm delivery location", fontWeight = FontWeight.ExtraBold) }
    }
    if (searchOpen) {
        AlertDialog(
            onDismissRequest = { searchJob?.cancel(); searchOpen = false },
            title = { Text("Find your delivery address") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = query, onValueChange = { query = it }, label = { Text("Locality, street or pincode") },
                        singleLine = true, modifier = Modifier.fillMaxWidth())
                    if (searching) LinearProgressIndicator(Modifier.fillMaxWidth())
                    if (searchError.isNotBlank()) Text(searchError, color = Muted)
                    Column(Modifier.heightIn(max = 220.dp).verticalScroll(rememberScrollState())) {
                        results.forEach { result ->
                            TextButton(onClick = { choosePoint(result.point); searchOpen = false }, modifier = Modifier.fillMaxWidth()) {
                                Text(result.title.ifBlank { "Select this location" })
                            }
                            Divider(color = Line)
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { searchAddress() }, enabled = !searching && query.trim().length >= 3) { Text("Search") } },
            dismissButton = { TextButton(onClick = { searchJob?.cancel(); searchOpen = false }) { Text("Cancel") } },
        )
    }
}

suspend fun reverseGeocodeLocation(context: Context, latitude: Double, longitude: Double): ReverseGeocodedAddress? =
    withContext(Dispatchers.IO) {
        if (!Geocoder.isPresent()) return@withContext null
        try {
            @Suppress("DEPRECATION")
            val result = Geocoder(context, Locale("en", "IN")).getFromLocation(latitude, longitude, 1)
            val address = result?.firstOrNull() ?: return@withContext null
            val street = address.thoroughfare ?: address.subThoroughfare ?: address.featureName.orEmpty()
            val area = address.subLocality ?: address.locality ?: address.subAdminArea.orEmpty()
            val city = address.locality ?: address.subAdminArea ?: address.adminArea.orEmpty()
            ReverseGeocodedAddress(street, area, city, address.getAddressLine(0).orEmpty())
        } catch (_: Exception) {
            null
        }
    }
