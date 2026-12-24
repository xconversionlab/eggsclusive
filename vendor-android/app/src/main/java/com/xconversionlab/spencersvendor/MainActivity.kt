package com.xconversionlab.spencersvendor

import android.content.Context
import android.os.Bundle
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.ExitToApp
import androidx.compose.material.icons.filled.ReceiptLong
import androidx.compose.material.icons.filled.Storefront
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.NumberFormat
import java.util.Date
import java.text.SimpleDateFormat
import java.util.Locale
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private val Navy = Color(0xFF10243C)
private val Blue = Color(0xFF1265B3)
private val Paper = Color(0xFFF5F7FA)
private val Ink = Color(0xFF14243A)
private val Muted = Color(0xFF53657A)
private val Line = Color(0xFFE0E7EF)
private val Green = Color(0xFF16845A)
private val Red = Color(0xFFB42318)
private const val PREFS = "spencers_vendor_session"
private const val KEY_ALIAS = "spencers_vendor_session_key"

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(colorScheme = lightColorScheme(
                primary = Navy, onPrimary = Color.White, secondary = Blue,
                background = Paper, surface = Color.White, onSurface = Ink, outline = Line,
            ), shapes = Shapes(extraSmall = RoundedCornerShape(6.dp), small = RoundedCornerShape(10.dp), medium = RoundedCornerShape(14.dp), large = RoundedCornerShape(18.dp), extraLarge = RoundedCornerShape(24.dp))) {
                Surface(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top)), color = Paper) { VendorApp() }
            }
        }
    }
}

private data class VendorProfile(
    val id: String, val name: String, val phone: String, val status: String,
    val pincodes: List<String>, val accepting: Boolean, val opensAt: String, val closesAt: String,
)
private data class VendorOrder(
    val id: String, val customerName: String, val phone: String, val eggs: Int, val water: Int,
    val milk: Int, val curd: Int, val totalPaise: Int, val paymentMethod: String,
    val paymentStatus: String, val status: String, val address: String, val createdAt: Long,
    val additionalProducts: List<String> = emptyList(),
)
private data class VendorStock(
    val key: String, val units: Int, val lowAt: Int, val available: Boolean,
    val name: String = key, val catalogEnabled: Boolean = false,
)
private class ApiException(val statusCode: Int, override val message: String) : Exception(message)

private fun JSONArray?.strings(): List<String> =
    if (this == null) emptyList() else (0 until length()).map { optString(it) }.filter { it.isNotBlank() }

private fun parseVendor(j: JSONObject) = VendorProfile(
    j.optString("id"), j.optString("name"), j.optString("phone"), j.optString("status"),
    j.optJSONArray("servicePincodes").strings(), j.optBoolean("acceptingOrders"),
    j.optString("opensAt", "05:00"), j.optString("closesAt", "14:00"),
)
private fun parseOrder(j: JSONObject) = VendorOrder(
    j.optString("id"), j.optString("customerName"), j.optString("phone"),
    j.optInt("eggQuantity"), j.optInt("waterCanQuantity"), j.optInt("milkQuantity"), j.optInt("curdQuantity"),
    j.optInt("totalPaise"), j.optString("paymentMethod"), j.optString("paymentStatus"), j.optString("status"),
    listOf(j.optString("addressLabel"), j.optString("addressLine"), j.optString("city"), j.optString("pincode"))
        .filter { it.isNotBlank() }.joinToString(", "),
    j.optLong("createdAt"),
    j.optJSONArray("additionalItems")?.let { items -> (0 until items.length()).mapNotNull { index -> items.optJSONObject(index)?.let { item -> "${item.optString("productName", item.optString("productKey"))} × ${item.optInt("quantity")}" } } }.orEmpty(),
)
private fun parseStock(j: JSONObject) = VendorStock(
    j.optString("productKey"), j.optInt("stockUnits"), j.optInt("lowStockAt"), j.optBoolean("available"),
    j.optString("productName", j.optString("productKey")), j.optBoolean("catalogEnabled"),
)
private fun money(paise: Int): String {
    val f = NumberFormat.getCurrencyInstance(Locale("en", "IN"))
    f.maximumFractionDigits = 2
    f.minimumFractionDigits = 0
    return f.format(paise / 100.0)
}
private fun dateText(time: Long): String {
    val f = SimpleDateFormat("dd MMM, hh:mm a", Locale("en", "IN"))
    f.timeZone = java.util.TimeZone.getTimeZone("Asia/Kolkata")
    return f.format(Date(time))
}

private fun api(
    path: String, method: String = "GET", body: JSONObject? = null, token: String? = null,
): JSONObject {
    val connection = (URL(BuildConfig.API_BASE_URL.trimEnd('/') + path).openConnection() as HttpURLConnection).apply {
        requestMethod = method
        connectTimeout = 15000
        readTimeout = 18000
        doInput = true
        setRequestProperty("Accept", "application/json")
        setRequestProperty("Cache-Control", "no-store")
        if (body != null) {
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
        }
        if (!token.isNullOrBlank()) setRequestProperty("Authorization", "Bearer " + token)
    }
    try {
        if (body != null) connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        val status = connection.responseCode
        val stream = if (status in 200..299) connection.inputStream else connection.errorStream
        val content = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
        val result = try { if (content.isBlank()) JSONObject() else JSONObject(content) } catch (_: Exception) { JSONObject() }
        if (status !in 200..299 || !result.optBoolean("ok", status in 200..299)) {
            throw ApiException(status, result.optString("error").ifBlank { "Request failed (" + status + ")." })
        }
        return result
    } finally { connection.disconnect() }
}

private suspend fun loadDashboard(token: String): Triple<VendorProfile, List<VendorOrder>, List<VendorStock>> =
    withContext(Dispatchers.IO) {
        val session = api("/api/vendor/session", token = token)
        val orders = api("/api/vendor/orders", token = token).optJSONArray("orders") ?: JSONArray()
        val stock = api("/api/vendor/stock", token = token).optJSONArray("stock") ?: JSONArray()
        val vendor = session.optJSONObject("vendor") ?: throw IllegalStateException("Vendor profile missing.")
        Triple(
            parseVendor(vendor),
            (0 until orders.length()).mapNotNull { orders.optJSONObject(it)?.let(::parseOrder) },
            (0 until stock.length()).mapNotNull { stock.optJSONObject(it)?.let(::parseStock) },
        )
    }

private object TokenVault {
    private fun secretKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(
            KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build())
        return generator.generateKey()
    }
    fun read(context: Context): String {
        val stored = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("token", null) ?: return ""
        return try {
            val bytes = Base64.decode(stored, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
            String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8)
        } catch (_: Exception) { clear(context); "" }
    }
    fun write(context: Context, token: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val bytes = cipher.iv + cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("token", Base64.encodeToString(bytes, Base64.NO_WRAP)).apply()
    }
    fun clear(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }
}

@Composable
private fun VendorApp() {
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var token by remember { mutableStateOf(TokenVault.read(context)) }
    var vendor by remember { mutableStateOf<VendorProfile?>(null) }
    var orders by remember { mutableStateOf(emptyList<VendorOrder>()) }
    var stock by remember { mutableStateOf(emptyList<VendorStock>()) }
    var tab by remember { mutableStateOf("orders") }
    var loading by remember { mutableStateOf(token.isNotBlank()) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var deliveryOrder by remember { mutableStateOf<VendorOrder?>(null) }

    fun refresh() {
        if (token.isBlank()) return
        scope.launch {
            loading = true
            error = ""
            try {
                val data = loadDashboard(token)
                vendor = data.first; orders = data.second; stock = data.third
            } catch (e: Exception) {
                if (e is ApiException && e.statusCode == 401) {
                    TokenVault.clear(context); token = ""; vendor = null
                } else error = e.message ?: "Could not load vendor data."
            } finally { loading = false }
        }
    }
    LaunchedEffect(token) {
        if (token.isNotBlank()) {
            refresh()
            while (true) {
                delay(15000)
                if (!saving) {
                    try { stock = loadDashboard(token).third } catch (_: Exception) { /* Keep the last stock view; server rejects disabled products. */ }
                }
            }
        }
    }

    fun logout() {
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { api("/api/vendor/logout", "POST", JSONObject(), token) } }
            TokenVault.clear(context); token = ""; vendor = null; orders = emptyList(); stock = emptyList()
        }
    }
    suspend fun updateOrder(order: VendorOrder, status: String, cashCollected: Boolean? = null, deliveryOtp: String? = null) {
        saving = true; error = ""
        try {
            withContext(Dispatchers.IO) {
                val body = JSONObject().put("status", status)
                if (cashCollected != null) body.put("cashCollected", cashCollected)
                if (deliveryOtp != null) body.put("deliveryOtp", deliveryOtp)
                api("/api/vendor/orders/" + order.id + "/status", "POST", body, token)
            }
            message = when (status) {
                "accepted" -> "Order accepted."
                "preparing" -> "Order moved to packing."
                "out_for_delivery" -> "Order marked out for delivery."
                "delivered" -> "Delivery recorded."
                else -> "Order released for reassignment."
            }
            val data = loadDashboard(token)
            vendor = data.first; orders = data.second; stock = data.third
        } catch (e: Exception) { error = e.message ?: "Could not update order." }
        finally { saving = false }
    }

    if (token.isBlank()) {
        VendorLogin(onSignedIn = { newToken -> TokenVault.write(context, newToken); token = newToken })
        return
    }
    if (vendor == null && loading) {
        Box(Modifier.fillMaxSize().background(Paper), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                CircularProgressIndicator(color = Blue)
                Spacer(Modifier.height(12.dp))
                Text("Connecting to Spencer's Vendor", color = Navy, fontWeight = FontWeight.SemiBold)
            }
        }
        return
    }
    if (vendor == null) {
        Column(Modifier.fillMaxSize().background(Paper).padding(24.dp), verticalArrangement = Arrangement.Center) {
            Text("Vendor access unavailable", color = Navy, fontSize = 24.sp, fontWeight = FontWeight.Bold)
            Text(error.ifBlank { "This account is not approved for vendor access." }, color = Muted)
            Button(onClick = ::refresh) { Text("Try again") }
            TextButton(onClick = ::logout) { Text("Sign out") }
        }
        return
    }

    val profile = vendor!!
    val active = orders.count { it.status in listOf("placed", "accepted", "preparing", "out_for_delivery") }
    val newCount = orders.count { it.status == "placed" }
    val delivered = orders.count { it.status == "delivered" }

    Scaffold(
        containerColor = Paper,
        topBar = {
            Row(
                Modifier.fillMaxWidth().background(Color.White).padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("SPENCER'S ENTERPRISES", color = Blue, fontWeight = FontWeight.Bold, fontSize = 10.sp, letterSpacing = 1.5.sp)
                    Text("Partner workspace", color = Navy, fontWeight = FontWeight.Bold, fontSize = 20.sp)
                    Text(profile.name, color = Muted, fontSize = 12.sp, maxLines = 1)
                }
                IconButton(onClick = ::refresh, enabled = !loading) { Icon(Icons.Filled.Refresh, "Refresh", tint = Navy) }
                IconButton(onClick = ::logout) { Icon(Icons.Filled.ExitToApp, "Sign out", tint = Navy) }
            }
        },
        bottomBar = {
            NavigationBar(containerColor = Color.White, tonalElevation = 0.dp) {
                val navColors = NavigationBarItemDefaults.colors(selectedIconColor = Blue, selectedTextColor = Navy, indicatorColor = Color(0xFFEAF2FA), unselectedIconColor = Muted, unselectedTextColor = Muted)
                NavigationBarItem(tab == "orders", { tab = "orders" }, icon = { Icon(Icons.Filled.ReceiptLong, null) }, label = { Text("Orders", fontWeight = FontWeight.SemiBold) }, colors = navColors)
                NavigationBarItem(tab == "stock", { tab = "stock" }, icon = { Icon(Icons.Filled.Inventory2, null) }, label = { Text("Stock", fontWeight = FontWeight.SemiBold) }, colors = navColors)
                NavigationBarItem(tab == "shop", { tab = "shop" }, icon = { Icon(Icons.Filled.Storefront, null) }, label = { Text("Shop", fontWeight = FontWeight.SemiBold) }, colors = navColors)
            }
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            if (error.isNotBlank()) Text(error, color = Red, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 5.dp))
            if (message.isNotBlank()) Text(message, color = Green, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp))
            when (tab) {
                "orders" -> OrdersScreen(orders, active, newCount, delivered, saving || loading) { order, status ->
                    if (status == "delivered") deliveryOrder = order
                    else scope.launch { updateOrder(order, status) }
                }
                "stock" -> StockScreen(stock, saving) { row ->
                    scope.launch {
                        saving = true
                        try {
                            val result = withContext(Dispatchers.IO) {
                                api("/api/vendor/stock", "POST",
                                    JSONObject().put("productKey", row.key).put("stockUnits", row.units)
                                        .put("lowStockAt", row.lowAt).put("available", row.available), token)
                            }
                            val arr = result.optJSONArray("stock") ?: JSONArray()
                            stock = (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::parseStock) }
                            message = "Stock updated."
                        } catch (e: Exception) { error = e.message ?: "Could not save stock." }
                        finally { saving = false }
                    }
                }
                else -> ShopScreen(profile, saving) { accepting, opens, closes ->
                    scope.launch {
                        saving = true
                        try {
                            val result = withContext(Dispatchers.IO) {
                                api("/api/vendor/profile", "POST",
                                    JSONObject().put("acceptingOrders", accepting).put("opensAt", opens).put("closesAt", closes), token)
                            }
                            vendor = result.optJSONObject("vendor")?.let(::parseVendor) ?: profile
                            message = "Shop settings saved."
                        } catch (e: Exception) { error = e.message ?: "Could not save shop settings." }
                        finally { saving = false }
                    }
                }
            }
        }
    }

    deliveryOrder?.let { order ->
        var otp by remember(order.id) { mutableStateOf("") }
        var cashReceived by remember(order.id) { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = { deliveryOrder = null },
            title = { Text("Verify delivery OTP") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Ask the customer for the 6-digit OTP at their doorstep.")
                    OutlinedTextField(otp, { otp = it.filter(Char::isDigit).take(6) }, label = { Text("Delivery OTP") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true)
                    if (order.paymentMethod == "cash_on_delivery") {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(cashReceived, { cashReceived = it })
                            Text("Legacy cash order: cash collected")
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(enabled = otp.length == 6 && !saving, onClick = {
                    deliveryOrder = null
                    scope.launch { updateOrder(order, "delivered", if (order.paymentMethod == "cash_on_delivery") cashReceived else null, otp) }
                }) { Text("Verify and deliver") }
            },
            dismissButton = { TextButton(onClick = { deliveryOrder = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun VendorLogin(onSignedIn: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = androidx.compose.ui.platform.LocalContext.current
    val onboarding = remember { context.getSharedPreferences("vendor_onboarding", Context.MODE_PRIVATE) }
    var mode by rememberSaveable { mutableStateOf(if (onboarding.getBoolean("submitted", false)) "pending" else "register") }
    var shopName by rememberSaveable { mutableStateOf("") }
    var shopAddress by rememberSaveable { mutableStateOf("") }
    var pincodes by rememberSaveable { mutableStateOf("") }
    var phone by rememberSaveable { mutableStateOf(onboarding.getString("phone", "").orEmpty()) }
    var otp by remember { mutableStateOf("") }
    var requested by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }

    Column(
        Modifier.fillMaxSize().background(Paper).verticalScroll(rememberScrollState()).imePadding().padding(22.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Box(Modifier.size(60.dp).background(Navy, RoundedCornerShape(18.dp)), contentAlignment = Alignment.Center) {
            Text("S", color = Color.White, fontSize = 30.sp, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(20.dp))
        Text("SPENCER'S ENTERPRISES", color = Blue, fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.8.sp)
        Text(when (mode) { "register" -> "Become a partner"; "pending" -> "Application received"; else -> "Partner sign in" }, color = Navy, fontSize = 30.sp, fontWeight = FontWeight.Bold)
        Text("Manage your shop, fulfil orders and update inventory.", color = Muted, fontSize = 14.sp, lineHeight = 20.sp)
        Spacer(Modifier.height(22.dp))
        Card(colors = CardDefaults.cardColors(containerColor = Color.White), shape = RoundedCornerShape(22.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, Line)) {
            Column(Modifier.fillMaxWidth().padding(18.dp), verticalArrangement = Arrangement.spacedBy(11.dp)) {
                if (mode == "register") {
                    Text("Register your shop", color = Navy, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    Text("Your details will be reviewed by Spencer's Super Admin before you can sign in.", color = Muted, fontSize = 13.sp)
                    OutlinedTextField(shopName, { shopName = it.take(100) }, Modifier.fillMaxWidth(), label = { Text("Shop / business name") }, singleLine = true, enabled = !busy)
                    OutlinedTextField(phone, { phone = it.filter(Char::isDigit).take(10) }, Modifier.fillMaxWidth(), label = { Text("10-digit mobile number") }, singleLine = true, enabled = !busy, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone))
                    OutlinedTextField(shopAddress, { shopAddress = it.take(240) }, Modifier.fillMaxWidth(), label = { Text("Complete shop address") }, minLines = 2, enabled = !busy)
                    OutlinedTextField(pincodes, { pincodes = it.filter { c -> c.isDigit() || c == ',' || c == ' ' }.take(160) }, Modifier.fillMaxWidth(), label = { Text("Service pincodes") }, supportingText = { Text("Separate multiple 6-digit pincodes with commas") }, enabled = !busy)
                    val pins = pincodes.split(',', ' ').map { it.trim() }.filter { it.isNotEmpty() }.distinct()
                    val valid = shopName.trim().length >= 2 && phone.length == 10 && (phone.firstOrNull() ?: '0') in '6'..'9' && shopAddress.trim().length >= 5 && pins.isNotEmpty() && pins.size <= 20 && pins.all { it.length == 6 }
                    Button(onClick = {
                        scope.launch {
                            busy = true; error = ""; message = ""
                            try {
                                val data = JSONObject().put("name", shopName.trim()).put("phone", phone)
                                    .put("shopAddress", shopAddress.trim()).put("servicePincodes", JSONArray(pins))
                                withContext(Dispatchers.IO) { api("/api/vendor/auth/register", "POST", data) }
                                onboarding.edit().putBoolean("submitted", true).putString("phone", phone).apply()
                                mode = "pending"
                            } catch (e: Exception) { error = e.message ?: "Could not submit application." }
                            finally { busy = false }
                        }
                    }, enabled = valid && !busy, modifier = Modifier.fillMaxWidth().height(52.dp)) {
                        if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = Color.White, strokeWidth = 2.dp)
                        else Text("Submit registration", fontWeight = FontWeight.Bold)
                    }
                    if (error.isNotBlank()) Text(error, color = Red, fontSize = 13.sp)
                    TextButton(onClick = { mode = "login"; error = ""; message = "" }, enabled = !busy) { Text("Already registered? Sign in") }
                } else if (mode == "pending") {
                    Surface(color = Color(0xFFEAF2FA), shape = RoundedCornerShape(12.dp)) {
                        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Awaiting approval", color = Navy, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                            Text("Your application has been sent to Super Admin. Once approved, sign in with your registered mobile number.", color = Ink, fontSize = 14.sp, lineHeight = 20.sp)
                            Text("+91 $phone", color = Blue, fontWeight = FontWeight.Bold)
                        }
                    }
                    Button(onClick = { mode = "login"; requested = false; otp = ""; error = "" }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Check access / sign in") }
                    TextButton(onClick = { mode = "register"; phone = ""; error = "" }) { Text("Register a different shop") }
                } else {
                Text("Vendor sign in", color = Navy, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                OutlinedTextField(phone, { phone = it.filter(Char::isDigit).take(10) }, Modifier.fillMaxWidth(),
                    label = { Text("10-digit mobile number") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone))
                if (requested) OutlinedTextField(otp, { otp = it.filter(Char::isDigit).take(6) }, Modifier.fillMaxWidth(),
                    label = { Text("6-digit OTP") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword))
                Button(
                    onClick = {
                        scope.launch {
                            busy = true; error = ""; message = ""
                            try {
                                if (!requested) {
                                    val response = withContext(Dispatchers.IO) {
                                        api("/api/vendor/auth/request-otp", "POST", JSONObject().put("phone", phone))
                                    }
                                    requested = true
                                    message = response.optString("message", "OTP sent. Check your phone.")
                                } else {
                                    val response = withContext(Dispatchers.IO) {
                                        api("/api/vendor/auth/verify-otp", "POST",
                                            JSONObject().put("phone", phone).put("code", otp))
                                    }
                                    val value = response.optString("token")
                                    if (value.isBlank()) throw IllegalStateException("Vendor session was not returned.")
                                    onboarding.edit().putBoolean("submitted", true).putString("phone", phone).apply()
                                    onSignedIn(value)
                                }
                            } catch (e: Exception) { error = e.message ?: "Could not sign in." }
                            finally { busy = false }
                        }
                    },
                    enabled = !busy && phone.length == 10 && (!requested || otp.length == 6),
                    modifier = Modifier.fillMaxWidth().height(50.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Navy),
                ) {
                    if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = Color.White, strokeWidth = 2.dp)
                    else Text(if (requested) "Verify & sign in" else "Send OTP", fontWeight = FontWeight.Bold)
                }
                if (requested) TextButton(onClick = { requested = false; otp = "" }) { Text("Change mobile number") }
                if (message.isNotBlank()) Text(message, color = Green, fontSize = 12.sp)
                if (error.isNotBlank()) Text(error, color = Red, fontSize = 12.sp)
                TextButton(onClick = { mode = "register"; requested = false; otp = ""; error = ""; message = "" }, enabled = !busy) { Text("New vendor? Register your shop") }
                }
            }
        }
        Spacer(Modifier.height(14.dp))
        Text("Only vendor accounts approved by Spencer's platform operations can sign in.", color = Muted, fontSize = 12.sp)
    }
}

@Composable
private fun OrdersScreen(
    orders: List<VendorOrder>, active: Int, fresh: Int, delivered: Int,
    busy: Boolean, onAction: (VendorOrder, String) -> Unit,
) {
    var declinedOnly by rememberSaveable { mutableStateOf(false) }
    val visible = orders.filter { (it.status == "declined") == declinedOnly }
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
            Text("Order overview", color = Navy, fontSize = 24.sp, fontWeight = FontWeight.Bold)
            Text("Monitor your assigned deliveries", color = Muted, fontSize = 13.sp)
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Metric("New", fresh.toString(), Modifier.weight(1f))
            Metric("Active", active.toString(), Modifier.weight(1f))
            Metric("Delivered", delivered.toString(), Modifier.weight(1f))
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(selected = !declinedOnly, onClick = { declinedOnly = false }, label = { Text("Assigned") })
            FilterChip(selected = declinedOnly, onClick = { declinedOnly = true }, label = { Text("Declined (${orders.count { it.status == "declined" }})") })
        }
        if (visible.isEmpty()) {
            Column(Modifier.fillMaxWidth().padding(30.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text("No assigned orders yet", color = Navy, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                Text("Orders assigned to your shop will appear here.", color = Muted, fontSize = 13.sp)
            }
        } else {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                visible.forEach { order ->
                    key(order.id) { OrderCard(order, busy, onAction) }
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}

@Composable
private fun Metric(label: String, value: String, modifier: Modifier) {
    Card(modifier, colors = CardDefaults.cardColors(containerColor = Color.White),
        border = androidx.compose.foundation.BorderStroke(1.dp, Line), shape = RoundedCornerShape(15.dp)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.size(7.dp).background(if (label == "New") Blue else if (label == "Delivered") Green else Navy, RoundedCornerShape(4.dp)))
            Text(value, color = Navy, fontSize = 26.sp, fontWeight = FontWeight.Bold)
            Text(label, color = Muted, fontSize = 12.sp)
        }
    }
}

@Composable
private fun OrderCard(order: VendorOrder, busy: Boolean, onAction: (VendorOrder, String) -> Unit) {
    Card(colors = CardDefaults.cardColors(containerColor = Color.White), shape = RoundedCornerShape(18.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, Line)) {
        Column(Modifier.fillMaxWidth().padding(15.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(order.id, color = Muted, fontSize = 11.sp, modifier = Modifier.weight(1f), maxLines = 2)
                VendorStatus(order.status.replace('_', ' '), if (order.status == "cancelled") Red else if (order.status == "delivered") Green else Blue)
            }
            Text(order.customerName.ifBlank { "Customer" }, color = Navy, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            val products = mutableListOf<String>()
            if (order.eggs > 0) products += "Eggs × " + order.eggs
            if (order.water > 0) products += "Water cans × " + order.water
            if (order.milk > 0) products += "Milk × " + order.milk
            if (order.curd > 0) products += "Curd × " + order.curd
            products.addAll(order.additionalProducts)
            Column(Modifier.fillMaxWidth().background(Paper, RoundedCornerShape(12.dp)).padding(12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text("ORDER ITEMS", color = Muted, fontSize = 10.sp, letterSpacing = 1.sp)
                products.forEach { Text(it, color = Ink, fontSize = 14.sp, fontWeight = FontWeight.Medium) }
                if (products.isEmpty()) Text("Items unavailable", color = Muted, fontSize = 13.sp)
            }
            Text(order.address, color = Muted, fontSize = 12.sp, lineHeight = 17.sp)
            Text("Customer: " + order.phone, color = Muted, fontSize = 12.sp)
            HorizontalDivider(color = Line)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(dateText(order.createdAt), color = Muted, fontSize = 11.sp)
                Text(money(order.totalPaise), color = Navy, fontWeight = FontWeight.Bold, fontSize = 17.sp)
            }
            Text("Payment: " + order.paymentMethod.replace('_', ' ') + " · " + order.paymentStatus,
                color = Muted, fontSize = 11.sp)
            when (order.status) {
                "placed" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { onAction(order, "accepted") }, enabled = !busy, modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(containerColor = Navy)) { Text("Accept") }
                    OutlinedButton(onClick = { onAction(order, "rejected") }, enabled = !busy, modifier = Modifier.weight(1f)) { Text("Decline") }
                }
                "accepted" -> Button(onClick = { onAction(order, "preparing") }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("Start packing") }
                "preparing" -> Button(onClick = { onAction(order, "out_for_delivery") }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("Out for delivery") }
                "out_for_delivery" -> Button(onClick = { onAction(order, "delivered") }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("Mark delivered") }
                "delivered" -> Text("Order completed", color = Green, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                "declined" -> Text("Declined · awaiting reassignment", color = Red, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                "cancelled" -> Text("Order cancelled", color = Red, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun StockScreen(stock: List<VendorStock>, busy: Boolean, onSave: (VendorStock) -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(15.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Inventory", color = Navy, fontWeight = FontWeight.Bold, fontSize = 26.sp)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Metric("Products", stock.size.toString(), Modifier.weight(1f))
            Metric("Low stock", stock.count { it.units <= it.lowAt }.toString(), Modifier.weight(1f))
            Metric("Available", stock.count { it.available && it.catalogEnabled }.toString(), Modifier.weight(1f))
        }
        Text("Prices remain controlled by Spencer's platform. Update only your available quantities.", color = Muted, fontSize = 12.sp)
        if (stock.isEmpty()) Text("No catalogue items yet.", color = Muted)
        stock.forEach { item ->
            androidx.compose.runtime.key(item.key) { StockEditor(item.name, item, busy, onSave) }
        }
    }
}

@Composable
private fun StockEditor(label: String, initial: VendorStock, busy: Boolean, onSave: (VendorStock) -> Unit) {
    var units by remember(initial.key, initial.units) { mutableStateOf(initial.units.toString()) }
    var low by remember(initial.key, initial.lowAt) { mutableStateOf(initial.lowAt.toString()) }
    var available by remember(initial.key, initial.available) { mutableStateOf(initial.available) }
    Card(colors = CardDefaults.cardColors(containerColor = Color.White), shape = RoundedCornerShape(17.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, Line)) {
        Column(Modifier.fillMaxWidth().padding(15.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(label, color = Navy, fontSize = 17.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                VendorStatus(if (!initial.catalogEnabled) "Disabled" else if (initial.units <= initial.lowAt) "Low stock" else "In stock", if (!initial.catalogEnabled) Muted else if (initial.units <= initial.lowAt) Red else Green)
            }
            Text("Available units", color = Muted, fontSize = 12.sp)
            VendorStockStepper(units, { units = it }, busy)
            OutlinedTextField(low, { low = it.filter(Char::isDigit).take(6) }, Modifier.fillMaxWidth(),
                label = { Text("Low stock threshold") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), shape = RoundedCornerShape(12.dp))
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Available for orders", color = Ink, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Switch(available && initial.catalogEnabled, { available = it }, enabled = initial.catalogEnabled && !busy)
            }
            if (!initial.catalogEnabled) Text("Disabled by Super Admin", color = Muted, fontSize = 12.sp)
            Button(onClick = {
                onSave(initial.copy(units = (units.toIntOrNull() ?: 0).coerceIn(0, 100000),
                    lowAt = (low.toIntOrNull() ?: 0).coerceIn(0, 100000), available = available && initial.catalogEnabled))
            }, enabled = !busy && units.isNotBlank() && low.isNotBlank(), modifier = Modifier.fillMaxWidth()) {
                Text("Save stock")
            }
        }
    }
}

@Composable
private fun VendorStatus(label: String, tint: Color) {
    Surface(color = tint.copy(alpha = .09f), shape = RoundedCornerShape(8.dp)) {
        Text(label.replaceFirstChar { it.uppercase() }, modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
            color = tint, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun VendorStockStepper(value: String, onChange: (String) -> Unit, busy: Boolean) {
    val haptic = LocalHapticFeedback.current
    val quantity = value.toIntOrNull() ?: 0
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilledTonalIconButton(onClick = { haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove); onChange((quantity - 1).coerceAtLeast(0).toString()) },
            enabled = !busy && quantity > 0, modifier = Modifier.size(48.dp)) {
            Icon(Icons.Filled.Remove, "Decrease stock")
        }
        OutlinedTextField(value, { onChange(it.filter(Char::isDigit).take(6)) }, Modifier.weight(1f),
            singleLine = true, enabled = !busy, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            shape = RoundedCornerShape(12.dp))
        FilledTonalIconButton(onClick = { haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove); onChange((quantity + 1).coerceAtMost(100000).toString()) },
            enabled = !busy && quantity < 100000, modifier = Modifier.size(48.dp)) {
            Icon(Icons.Filled.Add, "Increase stock")
        }
    }
}

@Composable
private fun ShopScreen(vendor: VendorProfile, busy: Boolean, onSave: (Boolean, String, String) -> Unit) {
    var accepting by remember(vendor.accepting) { mutableStateOf(vendor.accepting) }
    var opens by remember(vendor.opensAt) { mutableStateOf(vendor.opensAt) }
    var closes by remember(vendor.closesAt) { mutableStateOf(vendor.closesAt) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(15.dp),
        verticalArrangement = Arrangement.spacedBy(13.dp)) {
        Text("Shop settings", color = Navy, fontWeight = FontWeight.Bold, fontSize = 26.sp)
        Text("Manage availability and operating hours", color = Muted, fontSize = 13.sp)
        Card(colors = CardDefaults.cardColors(containerColor = Color.White), shape = RoundedCornerShape(17.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, Line)) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                Text(vendor.name, color = Navy, fontWeight = FontWeight.Bold, fontSize = 19.sp)
                Text(vendor.phone, color = Muted, fontSize = 13.sp)
                Text("Service pincodes: " + vendor.pincodes.joinToString(", ").ifBlank { "Not configured" }, color = Muted, fontSize = 12.sp)
                Text("Account: " + vendor.status, color = Green, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        Card(colors = CardDefaults.cardColors(containerColor = Color.White), shape = RoundedCornerShape(17.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, Line)) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Shop availability", color = Navy, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(if (accepting) "Accepting new orders" else "Not accepting new orders",
                        color = Ink, fontSize = 13.sp, modifier = Modifier.weight(1f))
                    Switch(accepting, { accepting = it })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(opens, { opens = it.take(5) }, Modifier.weight(1f), label = { Text("Opens HH:MM") }, singleLine = true)
                    OutlinedTextField(closes, { closes = it.take(5) }, Modifier.weight(1f), label = { Text("Closes HH:MM") }, singleLine = true)
                }
                Button(onClick = { onSave(accepting, opens, closes) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                    Text("Save shop settings")
                }
            }
        }
    }
}
