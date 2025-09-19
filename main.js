import './style.css';

import firebase from 'firebase/app';
import 'firebase/firestore';

const firebaseConfig = {
  apiKey: "AIzaSyCvnmoA0tb75-bqTwRndwqJR1SkE8lPlio",
  authDomain: "vidtest-4d47a.firebaseapp.com",
  projectId: "vidtest-4d47a",
  storageBucket: "vidtest-4d47a.firebasestorage.app",
  messagingSenderId: "784716308859",
  appId: "1:784716308859:web:daa3a950aff998aa939dde"
};

function hasFirebaseConfig(cfg) {
  return Boolean(cfg && (cfg.projectId || (cfg.apiKey && cfg.authDomain)));
}

let firestore = null;
let firebaseConfigured = false;

try {
  if (hasFirebaseConfig(firebaseConfig)) {
    if (!firebase.apps.length) {
      firebase.initializeApp(firebaseConfig);
    }
    firestore = firebase.firestore();
    firebaseConfigured = true;
  } else {
    console.warn('Firebase config missing. Signaling will be disabled until you add config.');
  }
} catch (e) {
  console.error('Failed to initialize Firebase/Firestore', e);
}

const servers = {
  iceServers: [
    {
      urls: ['stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'],
    },
  ],
  iceCandidatePoolSize: 10,
};

// Global State
const pc = new RTCPeerConnection(servers);
let localStream = null;
let remoteStream = null;

// HTML elements
const webcamButton = document.getElementById('webcamButton');
const webcamVideo = document.getElementById('webcamVideo');
const callButton = document.getElementById('callButton');
const callInput = document.getElementById('callInput');
const answerButton = document.getElementById('answerButton');
const remoteVideo = document.getElementById('remoteVideo');
const hangupButton = document.getElementById('hangupButton');
const statusEl = document.getElementById('status');

// Basic DOM guards & helpful defaults
if (!webcamButton || !webcamVideo || !callButton || !callInput || !answerButton || !remoteVideo || !hangupButton) {
  console.error('One or more required DOM elements are missing. Check index.html IDs.');
}

// Mute local preview to avoid feedback and allow autoplay
if (webcamVideo) {
  webcamVideo.muted = true;
}
// Helper to show status text on the page
function setStatus(text, color = '#c0392b') {
  if (statusEl) {
    statusEl.style.color = color;
    statusEl.textContent = text;
  } else {
    console.log('[Status]', text);
  }
}

async function listCameras() {
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      setStatus('Media devices API not supported in this browser.', '#c0392b');
      return;
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === 'videoinput');
    if (cams.length === 0) {
      setStatus('No camera devices found. Check Windows privacy settings and drivers.', '#c0392b');
    } else {
      setStatus(`Detected ${cams.length} camera(s). Click Start webcam.`, '#27ae60');
    }
  } catch (e) {
    setStatus(`Failed to enumerate devices: ${e?.message || e}`, '#c0392b');
  }
}

listCameras();

// Disable signaling buttons if not configured
if (!firebaseConfigured) {
  if (callButton) callButton.disabled = true;
  if (answerButton) answerButton.disabled = true;
}

// 1. Setup media sources

webcamButton && (webcamButton.onclick = async () => {
  console.log('[Webcam] Clicked');
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('getUserMedia not supported in this browser/context');
    }

    setStatus('Requesting camera/microphone permission...', '#2980b9');
    localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    console.log('[Webcam] Local stream acquired', localStream);
    setStatus('Camera started. You should see your preview.', '#27ae60');
    remoteStream = new MediaStream();

    // Push tracks from local stream to peer connection
    localStream.getTracks().forEach((track) => {
      console.log('[Webcam] Adding local track', track.kind);
      pc.addTrack(track, localStream);
    });

    // Pull tracks from remote stream, add to video stream
    pc.ontrack = (event) => {
      console.log('[Webcam] Remote track received', event.streams[0]);
      event.streams[0].getTracks().forEach((track) => {
        remoteStream.addTrack(track);
      });
    };

    if (webcamVideo) webcamVideo.srcObject = localStream;
    if (remoteVideo) remoteVideo.srcObject = remoteStream;

    if (callButton) callButton.disabled = false;
    if (answerButton) answerButton.disabled = false;
    if (webcamButton) webcamButton.disabled = true;
  } catch (err) {
    console.error('[Webcam] Failed to start webcam', err);
    let reason = 'Failed to access webcam/microphone.';
    if (err && typeof err === 'object') {
      const name = err.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        reason = 'Permission denied. Allow camera/mic in the browser.';
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        reason = 'No camera/mic found. Check device connection and drivers.';
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        reason = 'Camera is in use by another app (Teams/Zoom/etc). Close it and try again.';
      } else if (name === 'OverconstrainedError') {
        reason = 'Requested constraints not satisfied. Try default camera without special constraints.';
      } else if (name === 'SecurityError') {
        reason = 'Must access over HTTPS or localhost.';
      }
    }
    setStatus(reason, '#c0392b');
  }
});

// 2. Create an offer
callButton && (callButton.onclick = async () => {
  if (!firebaseConfigured || !firestore) {
    setStatus('Firebase config missing. Add your config in main.js to create calls.', '#c0392b');
    return;
  }
  // Reference Firestore collections for signaling
  const callDoc = firestore.collection('calls').doc();
  const offerCandidates = callDoc.collection('offerCandidates');
  const answerCandidates = callDoc.collection('answerCandidates');

  callInput.value = callDoc.id;

  // Get candidates for caller, save to db
  pc.onicecandidate = (event) => {
    event.candidate && offerCandidates.add(event.candidate.toJSON());
  };

  // Create offer
  const offerDescription = await pc.createOffer();
  await pc.setLocalDescription(offerDescription);

  const offer = {
    sdp: offerDescription.sdp,
    type: offerDescription.type,
  };

  await callDoc.set({ offer });

  // Listen for remote answer
  callDoc.onSnapshot((snapshot) => {
    const data = snapshot.data();
    if (!pc.currentRemoteDescription && data?.answer) {
      const answerDescription = new RTCSessionDescription(data.answer);
      pc.setRemoteDescription(answerDescription);
    }
  });

  // When answered, add candidate to peer connection
  answerCandidates.onSnapshot((snapshot) => {
    snapshot.docChanges().forEach((change) => {
      if (change.type === 'added') {
        const candidate = new RTCIceCandidate(change.doc.data());
        pc.addIceCandidate(candidate);
      }
    });
  });

  hangupButton.disabled = false;
});

// 3. Answer the call with the unique ID
answerButton && (answerButton.onclick = async () => {
  if (!firebaseConfigured || !firestore) {
    setStatus('Firebase config missing. Add your config in main.js to answer calls.', '#c0392b');
    return;
  }
  const callId = callInput.value;
  const callDoc = firestore.collection('calls').doc(callId);
  const answerCandidates = callDoc.collection('answerCandidates');
  const offerCandidates = callDoc.collection('offerCandidates');

  pc.onicecandidate = (event) => {
    event.candidate && answerCandidates.add(event.candidate.toJSON());
  };

  const callData = (await callDoc.get()).data();

  const offerDescription = callData.offer;
  await pc.setRemoteDescription(new RTCSessionDescription(offerDescription));

  const answerDescription = await pc.createAnswer();
  await pc.setLocalDescription(answerDescription);

  const answer = {
    type: answerDescription.type,
    sdp: answerDescription.sdp,
  };

  await callDoc.update({ answer });

  offerCandidates.onSnapshot((snapshot) => {
    snapshot.docChanges().forEach((change) => {
      console.log(change);
      if (change.type === 'added') {
        let data = change.doc.data();
        pc.addIceCandidate(new RTCIceCandidate(data));
      }
    });
  });
});

// 4. Hangup logic
hangupButton && (hangupButton.onclick = () => {
  console.log('[Hangup] Stopping tracks and closing connection');
  try {
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
    }
    if (remoteStream) {
      remoteStream.getTracks().forEach((t) => t.stop());
    }
    try {
      pc.getSenders().forEach((sender) => {
        try { pc.removeTrack(sender); } catch (_) {}
      });
    } catch (_) {}
    try { pc.close(); } catch (_) {}
  } finally {
    if (webcamVideo) webcamVideo.srcObject = null;
    if (remoteVideo) remoteVideo.srcObject = null;
    if (hangupButton) hangupButton.disabled = true;
    if (callButton) callButton.disabled = true;
    if (answerButton) answerButton.disabled = true;
    if (webcamButton) webcamButton.disabled = false;
  }
});
