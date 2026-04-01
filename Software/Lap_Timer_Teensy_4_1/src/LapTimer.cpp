#include <LapTimer.h>

void LapTimer::init(void){
    // SX1262 has the following connections:
    // NSS pin:   10
    // DIO1 pin:  A2
    // NRST pin:  A1
    // BUSY pin:  A3
    SX1262 _radio = new Module(10, A2, A1, A3);
    this->radio = _radio;

    // initialize SX1262 with default settings
    Serial.print(F("[SX1262] Initializing ... "));
    this->PingPongVarible.state = radio.begin();
    if (this->PingPongVarible.state == RADIOLIB_ERR_NONE) {
        Serial.println(F("success!"));
    } else {
        Serial.print(F("failed, code "));
        Serial.println(this->PingPongVarible.state);
        while (true) { delay(10); }
    }
}

void LapTimer::PingPongInit(void){
    // set the function that will be called
    // when new packet is received
    radio.setDio1Action(this->process_wrapper);

    #if defined(LAP_TIMER_MASTER)
        // send the first packet on this node
        Serial.print(F("[SX1262] Sending first packet ... "));
        this->PingPongVarible.transmissionState = radio.startTransmit("Hello World!");
        this->PingPongVarible.transmitFlag = true;
    #else
        // start listening for LoRa packets on this node
        Serial.print(F("[SX1262] Starting to listen ... "));
        this->PingPongVarible.state = radio.startReceive();
        if (this->PingPongVarible.state == RADIOLIB_ERR_NONE) {
        Serial.println(F("success!"));
        } else {
        Serial.print(F("failed, code "));
        Serial.println(this->PingPongVarible.state);
        while (true) { delay(10); }
        }
    #endif
}
void LapTimer::PingPongLoop(void){
    // check if the previous operation finished
    if(this->PingPongVarible.operationDone) {
        // reset flag
        this->PingPongVarible.operationDone = false;

        if(this->PingPongVarible.transmitFlag) {
        // the previous operation was transmission, listen for response
        // print the result
        if (this->PingPongVarible.transmissionState == RADIOLIB_ERR_NONE) {
            // packet was successfully sent
            Serial.println(F("transmission finished!"));

        } else {
            Serial.print(F("failed, code "));
            Serial.println(this->PingPongVarible.transmissionState);

        }

        // listen for response
        radio.startReceive();
        this->PingPongVarible.transmitFlag = false;

        } else {
        // the previous operation was reception
        // print data and send another packet
        String str;
        this->PingPongVarible.state = radio.readData(str);

        if (this->PingPongVarible.state == RADIOLIB_ERR_NONE) {
            // packet was successfully received
            Serial.println(F("[SX1262] Received packet!"));

            // print data of the packet
            Serial.print(F("[SX1262] Data:\t\t"));
            Serial.println(str);

            // print RSSI (Received Signal Strength Indicator)
            Serial.print(F("[SX1262] RSSI:\t\t"));
            Serial.print(radio.getRSSI());
            Serial.println(F(" dBm"));

            // print SNR (Signal-to-Noise Ratio)
            Serial.print(F("[SX1262] SNR:\t\t"));
            Serial.print(radio.getSNR());
            Serial.println(F(" dB"));

        }

        // wait a second before transmitting again
        delay(1000);

        // send another one
        Serial.print(F("[SX1262] Sending another packet ... "));
        this->PingPongVarible.transmissionState = radio.startTransmit("Hello World!");
        this->PingPongVarible.transmitFlag = true;
        }
    
    }
}
void LapTimer::PingPongSetFlag(void){
    // we sent or received a packet, set the flag
    this->PingPongVarible.operationDone = true;
}

static void process_wrapper(void* arg){
    // Solution to pass a non-static function
    // ref:https://stackoverflow.com/questions/67463464/invalid-use-of-a-non-static-member-function-how-to-pass-a-function-pointer-of
    reinterpret_cast<LapTimer*>(arg)->PingPongSetFlag();
}